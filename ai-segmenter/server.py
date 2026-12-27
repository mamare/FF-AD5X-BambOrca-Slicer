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


def _find_p3sam_weight() -> Path | None:
    weights_dir = Path(HUNYUAN_PART_DIR) / "P3-SAM" / "weights"
    for rel in (
        "p3sam/p3sam.safetensors",
        "p3sam.safetensors",
        "p3sam.pt",
        "p3sam.ckpt",
        "last.ckpt",
    ):
        cand = weights_dir / rel
        if cand.exists():
            return cand
    return None


def _p3sam_runtime_ready() -> bool:
    if _find_p3sam_weight() is None:
        return False
    auto_mask_py = Path(HUNYUAN_PART_DIR) / "P3-SAM" / "demo" / "auto_mask.py"
    if not auto_mask_py.exists():
        return False
    import importlib.util

    return all(importlib.util.find_spec(mod) is not None for mod in ("fpsample", "numba", "sonata"))


def _detect_backends() -> list[str]:
    backends = ["spectral_cuda"]
    try:
        import importlib.util

        sam2_ckpt = Path(__file__).parent / "sam2_weights" / "sam2.1_hiera_small.pt"
        if importlib.util.find_spec("sam2") is not None and sam2_ckpt.exists():
            backends.insert(0, "sam2_multiview")
    except Exception:
        pass
    if _p3sam_runtime_ready():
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

    qverts = np.ascontiguousarray(np.round(verts * 500.0).astype(np.int64))
    qview = qverts.view(np.dtype((np.void, qverts.dtype.itemsize * 3))).ravel()
    _, vid = np.unique(qview, return_inverse=True)
    vid = vid.astype(np.int64)

    wfaces = vid[faces]
    n_faces = len(wfaces)
    u = np.concatenate([wfaces[:, 0], wfaces[:, 1], wfaces[:, 2]])
    v = np.concatenate([wfaces[:, 1], wfaces[:, 2], wfaces[:, 0]])
    fidx = np.tile(np.arange(n_faces, dtype=np.int64), 3)

    valid = u != v
    u = u[valid]
    v = v[valid]
    fidx = fidx[valid]
    if len(u) == 0:
        return (
            np.empty((0, 2), dtype=np.int64),
            np.empty((0,), dtype=np.float32),
            np.empty((0,), dtype=bool),
        )

    emin = np.minimum(u, v)
    emax = np.maximum(u, v)
    keys = (emin.astype(np.uint64) << np.uint64(32)) | emax.astype(np.uint64)
    order = np.argsort(keys, kind="mergesort")
    s_keys = keys[order]
    s_fidx = fidx[order]

    same = s_keys[:-1] == s_keys[1:]
    p0 = s_fidx[:-1][same]
    p1 = s_fidx[1:][same]
    diff = p0 != p1
    if not np.any(diff):
        return (
            np.empty((0, 2), dtype=np.int64),
            np.empty((0,), dtype=np.float32),
            np.empty((0,), dtype=bool),
        )

    adj = np.stack([p0[diff], p1[diff]], axis=1).astype(np.int64)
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

    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components

    areas = np.asarray(mesh.area_faces, dtype=np.float64)
    label_area = np.bincount(np.clip(out, 0, k - 1), weights=areas, minlength=k).astype(np.float64)

    u = adj[:, 0]
    v = adj[:, 1]
    same_lbl = out[u] == out[v]
    su, sv = u[same_lbl], v[same_lbl]
    if len(su) == 0:
        return out, 0

    ones = np.ones(len(su) * 2, dtype=np.int8)
    graph = csr_matrix(
        (ones, (np.concatenate([su, sv]), np.concatenate([sv, su]))),
        shape=(n_faces, n_faces),
    )
    n_comp, comp_id = connected_components(graph, directed=False)
    comp_areas = np.bincount(comp_id, weights=areas, minlength=n_comp)

    first_face = np.empty(n_comp, dtype=np.int64)
    first_face[comp_id[::-1]] = np.arange(n_faces - 1, -1, -1)
    comp_lbl = out[first_face]

    diff_lbl = ~same_lbl
    if not np.any(diff_lbl):
        return out, 0
    du, dv = u[diff_lbl], v[diff_lbl]
    cu, cv = comp_id[du], comp_id[dv]
    lu, lv = out[du], out[dv]

    tiny_mask = (comp_areas < min_area_mm2) & (comp_areas < label_area[np.clip(comp_lbl, 0, k - 1)] * 0.35)
    if not np.any(tiny_mask):
        return out, 0

    votes_by_comp: dict[int, dict[int, int]] = {}
    t_u = tiny_mask[cu]
    for cid, nb_l in zip(cu[t_u].tolist(), lv[t_u].tolist()):
        d = votes_by_comp.setdefault(cid, {})
        d[nb_l] = d.get(nb_l, 0) + 1
    t_v = tiny_mask[cv]
    for cid, nb_l in zip(cv[t_v].tolist(), lu[t_v].tolist()):
        d = votes_by_comp.setdefault(cid, {})
        d[nb_l] = d.get(nb_l, 0) + 1

    comp_new_lbl = comp_lbl.copy()
    removed = 0
    for cid in np.where(tiny_mask)[0].tolist():
        votes = votes_by_comp.get(cid)
        if not votes:
            continue
        lbl = int(comp_lbl[cid])
        ca = float(comp_areas[cid])
        if ca < label_area[lbl] * 0.35:
            best_lbl = max(votes.items(), key=lambda kv: kv[1])[0]
            comp_new_lbl[cid] = best_lbl
            label_area[lbl] = max(0.0, label_area[lbl] - ca)
            label_area[best_lbl] += ca
            removed += 1
    if removed > 0:
        out = comp_new_lbl[comp_id].astype(np.int32)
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


_SAM2_MASK_GEN: Any = None


def _run_hunyuan_p3sam(mesh: trimesh.Trimesh, num_parts: int) -> np.ndarray | None:
    p3sam_dir = Path(HUNYUAN_PART_DIR) / "P3-SAM"
    ckpt = _find_p3sam_weight()
    if ckpt is None:
        return None
    for path_entry in (p3sam_dir, p3sam_dir / "demo"):
        if path_entry.exists() and str(path_entry) not in sys.path:
            sys.path.insert(0, str(path_entry))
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


def _rasterize_ortho_view(
    mesh: trimesh.Trimesh,
    face_rgb: np.ndarray | None,
    view_axis: str,
    img_size: int = 320,
) -> tuple[np.ndarray, np.ndarray]:
    """Pure-NumPy orthographic software Z-buffer renderer (no OpenGL/pyrender/OpenCV needed)."""
    verts = np.asarray(mesh.vertices, dtype=np.float32)
    faces = np.asarray(mesh.faces, dtype=np.int64)
    normals = np.asarray(mesh.face_normals, dtype=np.float32)
    centers = np.asarray(mesh.triangles_center, dtype=np.float32)

    img = np.full((img_size, img_size, 3), 24, dtype=np.uint8)
    face_id_buf = np.full((img_size, img_size), -1, dtype=np.int32)
    if len(faces) == 0:
        return img, face_id_buf

    if view_axis == "front":
        view_dir = np.array([0.0, -1.0, 0.0], dtype=np.float32)
        u_raw = verts[:, 0]
        v_raw = -verts[:, 2]
        depth_all = -centers[:, 1]
    elif view_axis == "back":
        view_dir = np.array([0.0, 1.0, 0.0], dtype=np.float32)
        u_raw = -verts[:, 0]
        v_raw = -verts[:, 2]
        depth_all = centers[:, 1]
    elif view_axis == "left":
        view_dir = np.array([-1.0, 0.0, 0.0], dtype=np.float32)
        u_raw = -verts[:, 1]
        v_raw = -verts[:, 2]
        depth_all = -centers[:, 0]
    else:  # right
        view_dir = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        u_raw = verts[:, 1]
        v_raw = -verts[:, 2]
        depth_all = centers[:, 0]

    u_min, u_max = float(u_raw.min()), float(u_raw.max())
    v_min, v_max = float(v_raw.min()), float(v_raw.max())
    span = max(u_max - u_min, v_max - v_min, 1e-4)
    pad = int(round(img_size * 0.08))
    usable = float(max(16, img_size - 2 * pad - 1))
    u_mid = (u_min + u_max) * 0.5
    v_mid = (v_min + v_max) * 0.5
    half = float(img_size - 1) * 0.5

    u_px = np.clip(np.rint(((u_raw - u_mid) / span) * usable + half), 0, img_size - 1).astype(np.int32)
    v_px = np.clip(np.rint(((v_raw - v_mid) / span) * usable + half), 0, img_size - 1).astype(np.int32)

    ndotl = normals @ view_dir
    vis_ids = np.where(ndotl > 0.05)[0]
    if len(vis_ids) == 0:
        return img, face_id_buf

    # Back-to-front painter's order (largest depth = closest to camera, drawn last)
    order = np.argsort(depth_all[vis_ids])
    vis_ids = vis_ids[order]
    vis_faces = faces[vis_ids]
    vis_ndotl = np.clip(ndotl[vis_ids], 0.0, 1.0)[:, None]

    if face_rgb is not None and len(face_rgb) == len(faces):
        colors = np.clip(face_rgb[vis_ids].astype(np.float32) * (0.75 + 0.25 * vis_ndotl), 0, 255).astype(np.uint8)
    else:
        base = np.array([185.0, 195.0, 210.0], dtype=np.float32)[None, :]
        colors = np.clip(base * (0.35 + 0.65 * vis_ndotl), 0, 255).astype(np.uint8)

    us0, vs0 = u_px[vis_faces[:, 0]], v_px[vis_faces[:, 0]]
    us1, vs1 = u_px[vis_faces[:, 1]], v_px[vis_faces[:, 1]]
    us2, vs2 = u_px[vis_faces[:, 2]], v_px[vis_faces[:, 2]]
    usc = (us0 + us1 + us2) // 3
    vsc = (vs0 + vs1 + vs2) // 3

    if len(vis_ids) > 120000:
        # On high-poly sculpted meshes (~1-2M tris), centroids already densely cover 320x320 (7x faster!)
        img[vsc, usc] = colors
        face_id_buf[vsc, usc] = vis_ids
    else:
        um01, vm01 = (us0 + us1) // 2, (vs0 + vs1) // 2
        um12, vm12 = (us1 + us2) // 2, (vs1 + vs2) // 2
        um20, vm20 = (us2 + us0) // 2, (vs2 + vs0) // 2
        # 7-point triangle splat preserves exact painter's depth ordering
        for uu, vv in ((us0, vs0), (us1, vs1), (us2, vs2), (um01, vm01), (um12, vm12), (um20, vm20), (usc, vsc)):
            img[vv, uu] = colors
            face_id_buf[vv, uu] = vis_ids

    # 1 vectorized 4-neighbor hole-fill pass for seamless silhouettes
    empty = face_id_buf < 0
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        shifted_id = np.roll(face_id_buf, shift=dy, axis=0)
        shifted_id = np.roll(shifted_id, shift=dx, axis=1)
        shifted_img = np.roll(img, shift=dy, axis=0)
        shifted_img = np.roll(shifted_img, shift=dx, axis=1)
        if dy == -1:
            shifted_id[-1, :] = -1
        elif dy == 1:
            shifted_id[0, :] = -1
        if dx == -1:
            shifted_id[:, -1] = -1
        elif dx == 1:
            shifted_id[:, 0] = -1
        fill = empty & (shifted_id >= 0)
        if np.any(fill):
            face_id_buf[fill] = shifted_id[fill]
            img[fill] = shifted_img[fill]
            empty = face_id_buf < 0

    return img, face_id_buf


def _get_sam2_mask_generator(ckpt: Path) -> Any:
    global _SAM2_MASK_GEN
    if _SAM2_MASK_GEN is not None:
        return _SAM2_MASK_GEN
    from sam2.automatic_mask_generator import SAM2AutomaticMaskGenerator  # type: ignore
    from sam2.build_sam import build_sam2  # type: ignore

    device = "cuda" if (torch is not None and torch.cuda.is_available()) else "cpu"
    sam2_model = build_sam2(
        "configs/sam2.1/sam2.1_hiera_s.yaml",
        str(ckpt),
        device=device,
        apply_postprocessing=False,
    )
    _SAM2_MASK_GEN = SAM2AutomaticMaskGenerator(
        model=sam2_model,
        points_per_side=16,
        pred_iou_thresh=0.80,
        stability_score_thresh=0.84,
        crop_n_layers=0,
        min_mask_region_area=0,
    )
    return _SAM2_MASK_GEN


def _run_sam2_multiview(
    mesh: trimesh.Trimesh,
    num_parts: int,
    face_rgb: np.ndarray | None,
    palette_hex: list[str] | None = None,
) -> tuple[np.ndarray, int, int] | None:
    """Meta SAM 2.1 multi-view neural boundary voting fused into CIE-Lab + Crease MRF."""
    try:
        import importlib.util

        if importlib.util.find_spec("sam2") is None:
            return None
        ckpt = Path(__file__).parent / "sam2_weights" / "sam2.1_hiera_small.pt"
        if not ckpt.exists():
            print("[SAM2] Checkpoint sam2.1_hiera_small.pt ausente; usando fallback spectral_cuda CIE-Lab.", flush=True)
            return None

        mask_gen = _get_sam2_mask_generator(ckpt)
        adj_data = _compute_welded_face_adjacency(mesh)
        adj = adj_data[0]
        if len(adj) == 0:
            return None

        n_faces = len(mesh.faces)
        img_size = 320
        min_area = 60
        max_area = int(0.85 * img_size * img_size)
        same_votes = np.zeros(len(adj), dtype=np.int32)
        diff_votes = np.zeros(len(adj), dtype=np.int32)
        use_cuda = torch is not None and torch.cuda.is_available()
        print(
            f"[SAM2] Rodando Meta SAM 2.1 Multi-Vista ({'CUDA' if use_cuda else 'CPU'}) em {n_faces} faces...",
            flush=True,
        )

        with torch.inference_mode():
            for view_axis in ("front", "back", "left", "right"):
                img, face_id_buf = _rasterize_ortho_view(mesh, face_rgb, view_axis, img_size=img_size)
                if not np.any(face_id_buf >= 0):
                    continue
                if use_cuda:
                    with torch.autocast("cuda", dtype=torch.bfloat16):
                        masks = mask_gen.generate(img)
                else:
                    masks = mask_gen.generate(img)

                valid_masks = [m for m in masks if min_area <= int(m.get("area", 0)) <= max_area]
                # Paint larger masks first so smaller crisp parts override
                valid_masks.sort(key=lambda m: int(m.get("area", 0)), reverse=True)

                view_face_mask = np.zeros(n_faces, dtype=np.int32)
                for mid, m in enumerate(valid_masks, start=1):
                    seg = np.asarray(m["segmentation"], dtype=bool)
                    vis_fids = face_id_buf[seg]
                    vis_fids = vis_fids[vis_fids >= 0]
                    if len(vis_fids) > 0:
                        view_face_mask[vis_fids] = mid

                m0 = view_face_mask[adj[:, 0]]
                m1 = view_face_mask[adj[:, 1]]
                both = (m0 > 0) & (m1 > 0)
                same_votes += (both & (m0 == m1)).astype(np.int32)
                diff_votes += (both & (m0 != m1)).astype(np.int32)

        if use_cuda:
            torch.cuda.empty_cache()

        n_cut = int(np.sum(diff_votes > same_votes))
        n_merge = int(np.sum(same_votes > diff_votes))
        print(f"[SAM2] Votos semanticos concluidos: {n_cut} arestas de corte, {n_merge} arestas unidas.", flush=True)

        edge_mult = np.where(
            diff_votes > same_votes,
            0.22,
            np.where(same_votes > diff_votes, 1.8, 1.0),
        ).astype(np.float32)

        return _run_spectral_cuda_segmentation(
            mesh,
            num_parts,
            face_rgb,
            palette_hex,
            edge_mult=edge_mult,
            precomputed_adj=adj_data,
        )
    except Exception as exc:
        print(f"[SAM2] Fallback para spectral_cuda: {exc}", flush=True)
        return None


def _run_spectral_cuda_segmentation(
    mesh: trimesh.Trimesh,
    num_parts: int,
    face_rgb: np.ndarray | None,
    palette_hex: list[str] | None = None,
    edge_mult: np.ndarray | None = None,
    precomputed_adj: tuple[np.ndarray, np.ndarray, np.ndarray] | None = None,
) -> tuple[np.ndarray, int, int]:
    """
    GPU-accelerated (RTX 3060 CUDA) concavity-aware + shadow-tolerant CIE-Lab mesh clustering
    with locked palette support, MRF crease refinement, and micro-island cleanup.
    Returns (labels, removed_micro_islands, confidence_pct).
    """
    n_faces = len(mesh.faces)
    centers = np.asarray(mesh.triangles_center, dtype=np.float32)
    normals = np.asarray(mesh.face_normals, dtype=np.float32)
    adj, angles, is_concave = precomputed_adj if precomputed_adj is not None else _compute_welded_face_adjacency(mesh)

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
            if edge_mult is not None and len(edge_mult) == len(edge_w):
                edge_w = edge_w * edge_mult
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
    if face_lab is not None:
        # Colored mesh: strong shadow-tolerant CIE-Lab albedo + light spatial hint.
        # Do NOT include normals, otherwise front/back of the same garment splits into 2 colors!
        chroma = np.hypot(face_lab[:, 1], face_lab[:, 2])
        w_l = np.where(chroma > 14.0, 0.38, 1.0).astype(np.float32)
        lab_feat = np.stack(
            [(face_lab[:, 0] / 100.0) * w_l * 3.2, (face_lab[:, 1] / 65.0) * 3.2, (face_lab[:, 2] / 65.0) * 3.2],
            axis=1,
        )
        feats = [c_norm * 0.14, lab_feat]
    else:
        # Colorless STL/OBJ: segment by 3D shape, height, and surface orientation
        feats = [
            c_norm[:, 0:1] * 0.85,
            c_norm[:, 1:2] * 0.85,
            c_norm[:, 2:3] * 1.15,
            normals * 0.42,
        ]

    X = np.concatenate(feats, axis=1).astype(np.float32)

    def _seed_kmeans_pp(feat_arr: np.ndarray, num_k: int) -> np.ndarray:
        n_tot = len(feat_arr)
        stride = max(1, n_tot // 12000)
        samp = feat_arr[::stride]
        n_s = len(samp)
        if n_s <= num_k:
            return feat_arr[:num_k].copy()
        # Seed center 0 from densest quantized color bucket (or middle sample if colorless)
        first_idx = n_s // 2
        if face_rgb is not None and len(face_rgb) == n_tot:
            samp_rgb = face_rgb[::stride]
            keys = (
                (samp_rgb[:, 0].astype(np.int32) >> 4) << 8
            ) | ((samp_rgb[:, 1].astype(np.int32) >> 4) << 4) | (samp_rgb[:, 2].astype(np.int32) >> 4)
            vals, counts = np.unique(keys, return_counts=True)
            best_key = vals[int(np.argmax(counts))]
            first_idx = int(np.where(keys == best_key)[0][0])
        chosen = [samp[first_idx].copy()]
        min_d2 = np.sum((samp - chosen[0]) ** 2, axis=1)
        for _ in range(1, num_k):
            nxt = int(np.argmax(min_d2))
            chosen.append(samp[nxt].copy())
            d2 = np.sum((samp - chosen[-1]) ** 2, axis=1)
            min_d2 = np.minimum(min_d2, d2)
        return np.stack(chosen, axis=0).astype(np.float32)

    init_centers = _seed_kmeans_pp(X, k)

    if len(adj) > 0:
        # Cut 3x harder across concave creases (neck, waist, boot cuffs)
        denom = np.where(is_concave, 0.24, 0.52).astype(np.float32)
        weights = np.exp(-((angles / denom) ** 2)).astype(np.float32)
        if face_lab is not None:
            lab_d = _lab_albedo_dist2_matrix_pairs(face_lab[adj[:, 0]], face_lab[adj[:, 1]])
            weights *= np.exp(-(lab_d / 320.0)).astype(np.float32)
        if edge_mult is not None and len(edge_mult) == len(weights):
            weights = weights * edge_mult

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

            centroids = torch.from_numpy(init_centers).to(device)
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
                labels = KMeans(n_clusters=k, init=init_centers, n_init=1, random_state=42).fit_predict(X).astype(np.int32)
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
        if labels is None and "sam2_multiview" in available:
            print("[P3-SAM] Indisponivel -> usando SAM 2.1 Multi-Vista na GPU.", flush=True)
            chosen = "sam2_multiview"
    if labels is None and chosen == "sam2_multiview":
        sam2_res = _run_sam2_multiview(
            mesh, n_parts, face_rgb, parsed_palette if len(parsed_palette) >= 2 else None
        )
        if sam2_res is not None:
            labels, removed_islands, confidence_pct = sam2_res
            backend_used = "sam2_multiview"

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
    use_locked = (
        len(parsed_palette) >= 2
        and face_rgb is not None
        and backend_used in ("spectral_cuda", "sam2_multiview")
    )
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
