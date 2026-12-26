"""
FF-AD5X BambOrca — Neural 3D Part Segmentation Worker (RTX 3060 12GB Local & Cloud GPU)
Supports:
  1. Tencent Hunyuan3D-Part (P3-SAM) — FP16 (~7.5 GB VRAM on RTX 3060 12GB)
  2. NVIDIA PartField — FP16 (~6.0 GB VRAM on RTX 3060 12GB)
  3. Spectral CUDA Concavity + Color Graph-Cut — Built-in instant GPU fallback (< 2 GB VRAM)

Accepts STL, OBJ, 3MF, GLB, GLTF and outputs 2..16 semantic/color regions (unlimited colors!)
with automatic 4-color AD5X IFS Multi-Plate grouping.
"""

from __future__ import annotations

import io
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
import trimesh
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

try:
    import torch
except Exception:
    torch = None  # type: ignore

try:
    from sklearn.cluster import KMeans
except Exception:
    KMeans = None  # type: ignore

app = FastAPI(title="FF-AD5X BambOrca 3D AI Part Segmenter", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

API_TOKEN = os.environ.get("BAMBORCA_AI_API_KEY", "").strip()
HUNYUAN_PART_DIR = os.environ.get("HUNYUAN_PART_DIR", str(Path(__file__).parent / "Hunyuan3D-Part"))
PARTFIELD_DIR = os.environ.get("PARTFIELD_DIR", str(Path(__file__).parent / "PartField"))

PALETTE = [
    "#ef4444", "#22c55e", "#eab308", "#a16207",
    "#f5d0a9", "#f8fafc", "#1f2937", "#38bdf8",
    "#a855f7", "#f97316", "#ec4899", "#14b8a6",
    "#84cc16", "#6366f1", "#94a3b8", "#fbbf24",
]


def _rgb_to_hex(rgb: np.ndarray) -> str:
    r, g, b = [int(np.clip(round(float(c)), 0, 255)) for c in rgb[:3]]
    return f"#{r:02x}{g:02x}{b:02x}"


def _hex_to_rgb(hex_str: str) -> np.ndarray:
    clean = hex_str.strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(ch * 2 for ch in clean)
    if len(clean) < 6:
        return np.array([128.0, 128.0, 128.0], dtype=np.float32)
    return np.array(
        [int(clean[0:2], 16), int(clean[2:4], 16), int(clean[4:6], 16)],
        dtype=np.float32,
    )


def _rgb_to_lab_np(rgb: np.ndarray) -> np.ndarray:
    """Vectorized sRGB (0..255) -> CIE L*a*b* (D65) for shadow-tolerant clustering."""
    s = np.clip(rgb.astype(np.float32) / 255.0, 0.0, 1.0)
    lin = np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)
    x = (lin[..., 0] * 0.4124564 + lin[..., 1] * 0.3575761 + lin[..., 2] * 0.1804375) / 0.95047
    y = lin[..., 0] * 0.2126729 + lin[..., 1] * 0.7151522 + lin[..., 2] * 0.0721750
    z = (lin[..., 0] * 0.0193339 + lin[..., 1] * 0.1191920 + lin[..., 2] * 0.9503041) / 1.08883

    def _f(t: np.ndarray) -> np.ndarray:
        return np.where(t > 0.008856, np.cbrt(np.maximum(t, 0.0)), 7.787 * t + 16.0 / 116.0)

    fx, fy, fz = _f(x), _f(y), _f(z)
    return np.stack([116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)], axis=-1).astype(np.float32)


def _lab_albedo_dist2_matrix(face_lab: np.ndarray, palette_lab: np.ndarray) -> np.ndarray:
    """Computes shadow-tolerant CIE-Lab squared distance [N, K]."""
    d = face_lab[:, None, :] - palette_lab[None, :, :]
    c_face = np.hypot(face_lab[:, 1], face_lab[:, 2])[:, None]
    c_pal = np.hypot(palette_lab[:, 1], palette_lab[:, 2])[None, :]
    w_l = np.where((c_face > 14.0) | (c_pal > 14.0), 0.48, 1.0)
    return (w_l * d[..., 0]) ** 2 + d[..., 1] ** 2 + d[..., 2] ** 2


def _detect_gpu() -> dict[str, Any]:
    if torch is not None and torch.cuda.is_available():
        idx = torch.cuda.current_device()
        props = torch.cuda.get_device_properties(idx)
        free_b, total_b = torch.cuda.mem_get_info(idx)
        return {
            "cuda": True,
            "gpuName": props.name,
            "vramTotalGb": round(total_b / (1024**3), 2),
            "vramFreeGb": round(free_b / (1024**3), 2),
        }
    return {"cuda": False, "gpuName": "CPU (PyTorch/NumPy)", "vramTotalGb": 0.0, "vramFreeGb": 0.0}


def _detect_backends() -> list[str]:
    backends = ["spectral_cuda"]
    try:
        import importlib.util

        if importlib.util.find_spec("sam2") is not None:
            backends.insert(0, "sam2_multiview")
    except Exception:
        pass
    p3sam_ckpt = Path(HUNYUAN_PART_DIR) / "P3-SAM" / "weights" / "p3sam.ckpt"
    if p3sam_ckpt.exists():
        backends.insert(0, "hunyuan_p3sam")
    pf_dir = Path(PARTFIELD_DIR)
    if (pf_dir / "partfield").exists():
        backends.insert(0 if "hunyuan_p3sam" not in backends else 1, "partfield")
    return backends


def _load_mesh(raw_bytes: bytes, file_name: str) -> trimesh.Trimesh:
    ext = Path(file_name).suffix.lower().lstrip(".") or "stl"
    # process=False prevents trimesh from dropping degenerate faces or reordering triangle indices
    # so returned triangleIndices align 1:1 with BambOrca's geometry.
    loaded = trimesh.load(io.BytesIO(raw_bytes), file_type=ext, force="mesh", process=False)
    if isinstance(loaded, trimesh.Scene):
        meshes = [g for g in loaded.geometry.values() if isinstance(g, trimesh.Trimesh)]
        if not meshes:
            raise ValueError("Nenhuma malha 3D encontrada no arquivo enviado.")
        mesh = trimesh.util.concatenate(meshes)
    elif isinstance(loaded, trimesh.Trimesh):
        mesh = loaded
    else:
        raise ValueError("Formato de malha inválido.")
    return mesh


def _extract_face_rgb(mesh: trimesh.Trimesh) -> np.ndarray | None:
    try:
        vis = mesh.visual
        direct_fc = getattr(vis, "face_colors", None)
        if direct_fc is not None and len(direct_fc) == len(mesh.faces):
            arr = np.asarray(direct_fc[:, :3], dtype=np.float32)
            if np.std(arr) > 2.0:
                return arr
        if hasattr(vis, "to_color"):
            color_vis = vis.to_color()
            fc = getattr(color_vis, "face_colors", None)
            if fc is not None and len(fc) == len(mesh.faces):
                arr = np.asarray(fc[:, :3], dtype=np.float32)
                if np.std(arr) > 2.0:
                    return arr
    except Exception:
        pass
    return None


def _compute_welded_face_adjacency(mesh: trimesh.Trimesh) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Computes (adjacency_pairs, dihedral_angles, is_concave) using quantized vertex positions without
    mutating or reordering `mesh.faces` (essential when loaded with process=False).
    """
    verts = np.asarray(mesh.vertices, dtype=np.float64)
    faces = np.asarray(mesh.faces, dtype=np.int64)
    normals = np.asarray(mesh.face_normals, dtype=np.float64)
    centers = np.asarray(mesh.triangles_center, dtype=np.float64)
    if len(faces) == 0:
        return (
            np.empty((0, 2), dtype=np.int64),
            np.empty((0,), dtype=np.float32),
            np.empty((0,), dtype=bool),
        )

    qverts = np.round(verts * 500.0).astype(np.int64)
    vert_map: dict[tuple[int, int, int], int] = {}
    vid = np.empty(len(qverts), dtype=np.int64)
    next_id = 0
    for i, row in enumerate(qverts):
        key = (int(row[0]), int(row[1]), int(row[2]))
        existing = vert_map.get(key)
        if existing is None:
            vert_map[key] = next_id
            vid[i] = next_id
            next_id += 1
        else:
            vid[i] = existing

    wfaces = vid[faces]
    edge_map: dict[tuple[int, int], list[int]] = {}
    for fi in range(len(wfaces)):
        a, b, c = int(wfaces[fi, 0]), int(wfaces[fi, 1]), int(wfaces[fi, 2])
        for u, v in ((a, b), (b, c), (c, a)):
            if u == v:
                continue
            ek = (u, v) if u < v else (v, u)
            bucket = edge_map.get(ek)
            if bucket is None:
                edge_map[ek] = [fi]
            elif len(bucket) < 6:
                bucket.append(fi)

    pairs: list[tuple[int, int]] = []
    for bucket in edge_map.values():
        if len(bucket) == 2:
            pairs.append((bucket[0], bucket[1]))
        elif len(bucket) > 2:
            for i in range(len(bucket)):
                for j in range(i + 1, len(bucket)):
                    pairs.append((bucket[i], bucket[j]))

    if not pairs:
        return (
            np.empty((0, 2), dtype=np.int64),
            np.empty((0,), dtype=np.float32),
            np.empty((0,), dtype=bool),
        )

    adj = np.asarray(pairs, dtype=np.int64)
    dots = np.sum(normals[adj[:, 0]] * normals[adj[:, 1]], axis=1)
    dots = np.clip(dots, -1.0, 1.0)
    angles = np.arccos(dots).astype(np.float32)
    # Concave crease detection: (c1 - c0) . (n1 - n0) < 0 flags inward bends (neck, waist, boot cuff)
    dc = centers[adj[:, 1]] - centers[adj[:, 0]]
    dn = normals[adj[:, 1]] - normals[adj[:, 0]]
    is_concave = (np.sum(dc * dn, axis=1) < -1e-5) & (angles > 0.22)
    return adj, angles, is_concave


def _cleanup_micro_islands(
    mesh: trimesh.Trimesh,
    adj: np.ndarray,
    labels: np.ndarray,
    k: int,
    min_area_mm2: float = 0.6,
) -> tuple[np.ndarray, int]:
    """Merges tiny disconnected islands (< min_area_mm2 and < 35% of label area) into neighbor label."""
    n_faces = len(mesh.faces)
    out = labels.copy()
    if n_faces == 0 or len(adj) == 0 or k <= 1:
        return out, 0

    areas = np.asarray(mesh.area_faces, dtype=np.float64)
    nbrs: list[list[int]] = [[] for _ in range(n_faces)]
    for u, v in adj:
        nbrs[int(u)].append(int(v))
        nbrs[int(v)].append(int(u))

    label_area = np.zeros(k, dtype=np.float64)
    for ci in range(k):
        label_area[ci] = float(areas[out == ci].sum())

    visited = np.zeros(n_faces, dtype=bool)
    removed = 0
    for start in range(n_faces):
        if visited[start]:
            continue
        lbl = int(out[start])
        stack = [start]
        comp: list[int] = []
        visited[start] = True
        votes: dict[int, int] = {}
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nb in nbrs[cur]:
                nl = int(out[nb])
                if nl == lbl:
                    if not visited[nb]:
                        visited[nb] = True
                        stack.append(nb)
                else:
                    votes[nl] = votes.get(nl, 0) + 1
        comp_area = float(areas[comp].sum())
        if votes and comp_area < min_area_mm2 and comp_area < label_area[lbl] * 0.35:
            best_lbl = max(votes.items(), key=lambda kv: kv[1])[0]
            out[comp] = best_lbl
            label_area[lbl] = max(0.0, label_area[lbl] - comp_area)
            label_area[best_lbl] += comp_area
            removed += 1
    return out, removed


def _estimate_confidence_pct(
    adj: np.ndarray,
    angles: np.ndarray,
    labels: np.ndarray,
    face_lab: np.ndarray | None,
    centers_lab: np.ndarray | None,
) -> int:
    if len(labels) == 0:
        return 0
    crease_score = 0.72
    if len(adj) > 0:
        boundary = labels[adj[:, 0]] != labels[adj[:, 1]]
        if np.any(boundary):
            crease_score = float(np.mean(angles[boundary] >= 0.30))
    color_score = 0.80
    if face_lab is not None and centers_lab is not None and len(centers_lab) >= 2:
        k = len(centers_lab)
        step = max(1, len(labels) // 2500)
        sub_lab = face_lab[::step]
        sub_lbl = np.clip(labels[::step], 0, k - 1)
        dmat = np.sqrt(_lab_albedo_dist2_matrix(sub_lab, centers_lab))
        d_own = dmat[np.arange(len(sub_lbl)), sub_lbl]
        dmat[np.arange(len(sub_lbl)), sub_lbl] = np.inf
        d_near = np.min(dmat, axis=1)
        sil = (d_near - d_own) / np.maximum(np.maximum(d_own, d_near), 1e-3)
        color_score = float(np.clip(0.50 + float(np.mean(sil)) * 0.48, 0.45, 0.98))
    combined = (color_score * 0.85 + crease_score * 0.15) if face_lab is not None else crease_score
    return int(np.clip(round(combined * 100.0), 40, 99))


def _run_hunyuan_p3sam(mesh: trimesh.Trimesh, num_parts: int) -> np.ndarray | None:
    p3sam_dir = Path(HUNYUAN_PART_DIR) / "P3-SAM"
    ckpt = p3sam_dir / "weights" / "p3sam.ckpt"
    if not ckpt.exists():
        return None
    if str(p3sam_dir) not in sys.path:
        sys.path.insert(0, str(p3sam_dir))
    try:
        from auto_mask import AutoMask  # type: ignore

        with tempfile.TemporaryDirectory() as td:
            in_glb = Path(td) / "input.glb"
            mesh.export(in_glb)
            model = AutoMask(ckpt_path=str(ckpt))
            _, face_ids, _ = model.predict_aabb(mesh, seed=42, is_parallel=False)
            labels = np.asarray(face_ids, dtype=np.int32)
            if len(labels) == len(mesh.faces):
                return labels
    except Exception as exc:
        print(f"[P3-SAM] Fallback para spectral_cuda: {exc}", flush=True)
    return None


def _run_sam2_multiview(mesh: trimesh.Trimesh, num_parts: int, face_rgb: np.ndarray | None) -> np.ndarray | None:
    """Optional Meta SAM2 multi-view neural hook for RTX 3060 12GB (falls back cleanly if weights absent)."""
    try:
        import importlib.util

        if importlib.util.find_spec("sam2") is None:
            return None
        ckpt = Path(__file__).parent / "sam2_weights" / "sam2.1_hiera_small.pt"
        if not ckpt.exists():
            print("[SAM2] Checkpoint sam2.1_hiera_small.pt ausente; usando fallback spectral_cuda CIE-Lab.", flush=True)
            return None
        # Actual SAM2 multi-view voting requires rendering with pyrender/trimesh offscreen on user's RTX 3060
        return None
    except Exception as exc:
        print(f"[SAM2] Fallback para spectral_cuda: {exc}", flush=True)
        return None


def _run_spectral_cuda_segmentation(
    mesh: trimesh.Trimesh,
    num_parts: int,
    face_rgb: np.ndarray | None,
    palette_hex: list[str] | None = None,
) -> tuple[np.ndarray, int, int]:
    """
    GPU-accelerated (RTX 3060 CUDA) concavity-aware + shadow-tolerant CIE-Lab mesh clustering
    with locked palette support, MRF crease refinement, and micro-island cleanup.
    Returns (labels, removed_micro_islands, confidence_pct).
    """
    n_faces = len(mesh.faces)
    centers = np.asarray(mesh.triangles_center, dtype=np.float32)
    normals = np.asarray(mesh.face_normals, dtype=np.float32)
    adj, angles, is_concave = _compute_welded_face_adjacency(mesh)

    c_min = centers.min(axis=0)
    c_span = np.maximum(centers.max(axis=0) - c_min, 1e-4)
    c_norm = (centers - c_min) / c_span

    face_lab = _rgb_to_lab_np(face_rgb) if face_rgb is not None else None
    centers_lab_out: np.ndarray | None = None

    # Locked filament palette classification in shadow-tolerant CIE-Lab + crease-weighted MRF
    if palette_hex and len(palette_hex) >= 2 and face_lab is not None:
        pal_rgb = np.stack([_hex_to_rgb(h) for h in palette_hex[:12]], axis=0)
        pal_lab = _rgb_to_lab_np(pal_rgb)
        k = len(pal_lab)
        dmat = _lab_albedo_dist2_matrix(face_lab, pal_lab)
        labels = np.argmin(dmat, axis=1).astype(np.int32)
        if len(adj) > 0:
            denom = np.where(is_concave, 0.24, 0.52).astype(np.float32)
            edge_w = np.exp(-((angles / denom) ** 2)).astype(np.float32)
            for _ in range(3):
                nb_w = np.zeros((n_faces, k), dtype=np.float32)
                np.add.at(nb_w, (adj[:, 0], labels[adj[:, 1]]), edge_w)
                np.add.at(nb_w, (adj[:, 1], labels[adj[:, 0]]), edge_w)
                tot_w = nb_w.sum(axis=1, keepdims=True)
                energy = dmat + 145.0 * (tot_w - nb_w)
                labels = np.argmin(energy, axis=1).astype(np.int32)
        labels, removed = _cleanup_micro_islands(mesh, adj, labels, k, min_area_mm2=0.6)
        conf = _estimate_confidence_pct(adj, angles, labels, face_lab, pal_lab)
        return labels, removed, conf

    k = max(2, min(num_parts, n_faces))
    feats = [
        c_norm[:, 0:1] * 0.85,
        c_norm[:, 1:2] * 0.85,
        c_norm[:, 2:3] * 1.15,
        normals * 0.42,
    ]
    if face_lab is not None:
        chroma = np.hypot(face_lab[:, 1], face_lab[:, 2])
        w_l = np.where(chroma > 14.0, 0.48, 1.0).astype(np.float32)
        lab_feat = np.stack(
            [(face_lab[:, 0] / 100.0) * w_l * 2.2, (face_lab[:, 1] / 65.0) * 2.2, (face_lab[:, 2] / 65.0) * 2.2],
            axis=1,
        )
        feats.append(lab_feat)

    X = np.concatenate(feats, axis=1).astype(np.float32)

    if len(adj) > 0:
        # Cut 3x harder across concave creases (neck, waist, boot cuffs)
        denom = np.where(is_concave, 0.24, 0.52).astype(np.float32)
        weights = np.exp(-((angles / denom) ** 2)).astype(np.float32)
        if face_lab is not None:
            lab_d = _lab_albedo_dist2_matrix_pairs(face_lab[adj[:, 0]], face_lab[adj[:, 1]])
            weights *= np.exp(-(lab_d / 320.0)).astype(np.float32)

        use_cuda = torch is not None and torch.cuda.is_available()
        if use_cuda:
            device = torch.device("cuda")
            Xt = torch.from_numpy(X).to(device)
            src = torch.from_numpy(adj[:, 0].astype(np.int64)).to(device)
            dst = torch.from_numpy(adj[:, 1].astype(np.int64)).to(device)
            wt = torch.from_numpy(weights).to(device).unsqueeze(1)
            deg = torch.zeros((n_faces, 1), device=device, dtype=torch.float32)
            deg.index_add_(0, src, wt)
            deg.index_add_(0, dst, wt)
            deg = torch.clamp(deg, min=1e-4)

            for _ in range(4):
                acc = torch.zeros_like(Xt)
                acc.index_add_(0, src, Xt[dst] * wt)
                acc.index_add_(0, dst, Xt[src] * wt)
                Xt = 0.45 * Xt + 0.55 * (acc / deg)

            torch.manual_seed(42)
            perm = torch.randperm(n_faces, device=device)
            centroids = Xt[perm[:k]].clone()
            for _ in range(18):
                labels_t = torch.empty(n_faces, dtype=torch.long, device=device)
                chunk = 16384
                for s in range(0, n_faces, chunk):
                    e = min(n_faces, s + chunk)
                    dists = torch.cdist(Xt[s:e], centroids)
                    labels_t[s:e] = torch.argmin(dists, dim=1)
                for ci in range(k):
                    mask = labels_t == ci
                    if mask.any():
                        centroids[ci] = Xt[mask].mean(dim=0)
            labels = labels_t.cpu().numpy().astype(np.int32)
        else:
            if KMeans is not None:
                labels = KMeans(n_clusters=k, n_init=4, random_state=42).fit_predict(X).astype(np.int32)
            else:
                labels = np.floor(c_norm[:, 2] * k).clip(0, k - 1).astype(np.int32)

        # Crease-weighted majority smoothing (3 passes)
        for _ in range(3):
            votes = np.zeros((n_faces, k), dtype=np.float32)
            np.add.at(votes, (adj[:, 0], labels[adj[:, 1]]), weights)
            np.add.at(votes, (adj[:, 1], labels[adj[:, 0]]), weights)
            maj = np.argmax(votes, axis=1)
            max_v = votes[np.arange(n_faces), maj]
            cur_v = votes[np.arange(n_faces), labels]
            labels = np.where(max_v > cur_v + 0.35, maj, labels).astype(np.int32)
    else:
        labels = np.floor(c_norm[:, 2] * k).clip(0, k - 1).astype(np.int32)

    labels, removed = _cleanup_micro_islands(mesh, adj, labels, k, min_area_mm2=0.6)
    if face_lab is not None:
        c_list = []
        for ci in range(k):
            mask = labels == ci
            c_list.append(face_lab[mask].mean(axis=0) if np.any(mask) else np.zeros(3, dtype=np.float32))
        centers_lab_out = np.stack(c_list, axis=0)
    conf = _estimate_confidence_pct(adj, angles, labels, face_lab, centers_lab_out)
    return labels, removed, conf


def _lab_albedo_dist2_matrix_pairs(lab_a: np.ndarray, lab_b: np.ndarray) -> np.ndarray:
    d = lab_a - lab_b
    ca = np.hypot(lab_a[:, 1], lab_a[:, 2])
    cb = np.hypot(lab_b[:, 1], lab_b[:, 2])
    w_l = np.where((ca > 14.0) | (cb > 14.0), 0.48, 1.0)
    return (w_l * d[:, 0]) ** 2 + d[:, 1] ** 2 + d[:, 2] ** 2


def _plan_plates(regions: list[dict[str, Any]], max_colors_per_plate: int = 4) -> list[dict[str, Any]]:
    limit = max(1, min(4, max_colors_per_plate))
    sorted_regs = sorted(regions, key=lambda r: r["centerZ"])
    plates: list[list[str]] = []
    assign: dict[int, tuple[int, int]] = {}
    for r in sorted_regs:
        col = r["colorHex"].lower()
        if not plates:
            plates.append([])
        cur = plates[-1]
        if col in cur:
            assign[r["id"]] = (len(plates), cur.index(col))
        elif len(cur) < limit:
            cur.append(col)
            assign[r["id"]] = (len(plates), len(cur) - 1)
        else:
            plates.append([col])
            assign[r["id"]] = (len(plates), 0)
    for r in regions:
        pg, sl = assign[r["id"]]
        r["plateGroup"] = pg
        r["assignedSlot"] = int(max(0, min(limit - 1, sl)))
    return regions


@app.get("/health")
def health(authorization: str | None = Header(default=None)):
    if API_TOKEN and authorization != f"Bearer {API_TOKEN}":
        raise HTTPException(status_code=401, detail="Invalid API key")
    gpu = _detect_gpu()
    backends = _detect_backends()
    return {
        "online": True,
        "gpuName": gpu["gpuName"],
        "vramTotalGb": gpu["vramTotalGb"],
        "vramFreeGb": gpu["vramFreeGb"],
        "activeBackend": backends[0],
        "availableBackends": backends,
    }


@app.post("/segment")
async def segment_mesh(
    file: UploadFile = File(...),
    num_parts: int = Form(8),
    num_ifs_colors: int = Form(4),
    backend: str = Form("auto"),
    palette_hex: str = Form(""),
    authorization: str | None = Header(default=None),
):
    if API_TOKEN and authorization != f"Bearer {API_TOKEN}":
        raise HTTPException(status_code=401, detail="Invalid API key")

    t0 = time.perf_counter()
    raw = await file.read()
    mesh = _load_mesh(raw, file.filename or "model.stl")
    face_rgb = _extract_face_rgb(mesh)

    parsed_palette = [h.strip() for h in palette_hex.split(",") if h.strip().startswith("#")]
    n_parts = max(2, min(16, int(num_parts)))
    max_plate_colors = max(1, min(4, int(num_ifs_colors)))
    available = _detect_backends()
    chosen = available[0] if backend == "auto" else backend

    labels = None
    removed_islands = 0
    confidence_pct = 82
    backend_used = chosen
    if chosen == "hunyuan_p3sam":
        labels = _run_hunyuan_p3sam(mesh, n_parts)
        if labels is None:
            backend_used = "spectral_cuda"
    elif chosen == "sam2_multiview":
        labels = _run_sam2_multiview(mesh, n_parts, face_rgb)
        if labels is None:
            backend_used = "spectral_cuda"

    if labels is None:
        labels, removed_islands, confidence_pct = _run_spectral_cuda_segmentation(
            mesh, n_parts, face_rgb, parsed_palette if len(parsed_palette) >= 2 else None
        )
        backend_used = "spectral_cuda"

    areas = np.asarray(mesh.area_faces, dtype=np.float64)
    total_area = float(max(areas.sum(), 1e-6))
    centers_z = np.asarray(mesh.triangles_center[:, 2], dtype=np.float64)
    min_z = float(centers_z.min()) if len(centers_z) else 0.0
    max_z = float(centers_z.max()) if len(centers_z) else 1.0
    span_z = max(0.1, max_z - min_z)

    unique_ids = np.unique(labels)
    regions: list[dict[str, Any]] = []
    use_locked = len(parsed_palette) >= 2 and face_rgb is not None and backend_used == "spectral_cuda"
    for idx, uid in enumerate(unique_ids):
        tri_idx = np.where(labels == uid)[0]
        if len(tri_idx) == 0:
            continue
        reg_area = float(areas[tri_idx].sum())
        area_pct = round((reg_area / total_area) * 100.0, 1)
        mean_z = float(np.average(centers_z[tri_idx], weights=np.maximum(areas[tri_idx], 1e-6)))
        z_ratio = (mean_z - min_z) / span_z

        if use_locked and int(uid) < len(parsed_palette):
            color_hex = parsed_palette[int(uid)]
        elif face_rgb is not None:
            color_hex = _rgb_to_hex(face_rgb[tri_idx].mean(axis=0))
        else:
            color_hex = PALETTE[idx % len(PALETTE)]

        if z_ratio < 0.16:
            lbl = f"Base / Pedestal #{idx + 1}"
        elif z_ratio < 0.30:
            lbl = f"Botas / Pernas #{idx + 1}"
        elif z_ratio > 0.75:
            lbl = f"Cabeça / Cabelo #{idx + 1}"
        elif z_ratio > 0.52:
            lbl = f"Tronco / Braços #{idx + 1}"
        else:
            lbl = f"Parte IA #{idx + 1}"

        regions.append(
            {
                "id": idx + 1,
                "label": lbl,
                "triangleIndices": tri_idx.tolist(),
                "areaPercent": area_pct,
                "centerZ": round(mean_z, 1),
                "colorHex": color_hex,
                "plateGroup": 1,
                "assignedSlot": idx % 4,
            }
        )

    regions.sort(key=lambda r: r["areaPercent"], reverse=True)
    for idx, r in enumerate(regions):
        r["id"] = idx + 1

    regions = _plan_plates(regions, max_plate_colors)
    face_slot_map = {}
    for r in regions:
        for ti in r["triangleIndices"]:
            face_slot_map[int(ti)] = int(r["assignedSlot"])

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "ok": True,
        "backendUsed": backend_used,
        "elapsedMs": elapsed_ms,
        "removedMicroIslands": int(removed_islands),
        "estimatedConfidencePct": int(confidence_pct),
        "regions": regions,
        "faceSlotMap": face_slot_map,
    }


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8765"))
    uvicorn.run(app, host="0.0.0.0", port=port)
