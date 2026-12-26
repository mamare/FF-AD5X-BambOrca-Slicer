"""
Live End-to-End Test Suite for the ACTUAL Built Electron Desktop App (`dist-electron/main.cjs` + `dist/`)
together with:
  - Live Python AI Segmenter worker (`ai-segmenter/server.py` on 127.0.0.1:8765)
  - Live mock FlashForge AD5X Stock HTTP API (127.0.0.1:18898)
  - Live mock FlashForge AD5X Legacy TCP Server (127.0.0.1:8899)
  - Live mock Z-Mod / Moonraker HTTP Server (127.0.0.1:17125)
"""

from __future__ import annotations

import base64
import http.server
import io
import json
import os
import shutil
import signal
import socketserver
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
SHOT_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/"
    "2cb6bf20-bf4c-4d09-aa5e-d9663b6a84a8/scratch/electron_screenshots"
)
FIXTURE_DIR = Path("/tmp/bamborca-test-fixtures")
PHOTO_PATH = Path(
    "/home/antigravity/upload/50d3e9a2-d876-4f86-b5ef-eb2a634d5e36/"
    "WhatsApp_Image_2026-12-01_at_10.41.20.jpeg"
)
AI_VENV_PYTHON = Path("/tmp/ai-seg-venv/bin/python")
STOCK_PORT = 18898
MOONRAKER_PORT = 17125
TCP_PORT = 8899
CDP_PORT = 9222


def _make_box_tris(w: float, d: float, h: float, cx: float, cy: float, cz: float):
    hx, hy, hz = w / 2, d / 2, h / 2
    p = [
        (cx - hx, cy - hy, cz - hz),
        (cx + hx, cy - hy, cz - hz),
        (cx + hx, cy + hy, cz - hz),
        (cx - hx, cy + hy, cz - hz),
        (cx - hx, cy - hy, cz + hz),
        (cx + hx, cy - hy, cz + hz),
        (cx + hx, cy + hy, cz + hz),
        (cx - hx, cy + hy, cz + hz),
    ]
    quads = [
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (2, 3, 7, 6),
        (1, 2, 6, 5),
        (3, 0, 4, 7),
    ]
    tris = []
    for a, b, c, dd in quads:
        tris.append((p[a], p[b], p[c]))
        tris.append((p[a], p[c], p[dd]))
    return tris


def _write_binary_stl(path: Path, tris) -> None:
    buf = bytearray(80 + 4 + len(tris) * 50)
    buf[:20] = b"BambOrcaTestFixture "
    struct.pack_into("<I", buf, 80, len(tris))
    off = 84
    for v0, v1, v2 in tris:
        struct.pack_into("<12fH", buf, off, 0, 0, 0, *v0, *v1, *v2, 0)
        off += 50
    path.write_bytes(buf)


def _write_colored_ply(path: Path, colored_tris) -> None:
    vert_count = len(colored_tris) * 3
    face_count = len(colored_tris)
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {vert_count}\n"
        "property float x\nproperty float y\nproperty float z\n"
        f"element face {face_count}\n"
        "property list uchar int vertex_indices\n"
        "property uchar red\nproperty uchar green\nproperty uchar blue\n"
        "end_header\n"
    ).encode("ascii")
    out = bytearray(header)
    for (v0, v1, v2), _rgb in colored_tris:
        for v in (v0, v1, v2):
            out.extend(struct.pack("<fff", *v))
    for i, (_tri, (r, g, b)) in enumerate(colored_tris):
        v0 = i * 3
        out.extend(struct.pack("<BiiiBBB", 3, v0, v0 + 1, v0 + 2, r, g, b))
    path.write_bytes(out)


def ensure_fixtures():
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    parts = [
        ((56, 56, 6), (0, 0, 3), (24, 24, 28)),
        ((18, 22, 16), (-14, 0, 14), (235, 190, 20)),
        ((18, 22, 16), (14, 0, 14), (215, 42, 42)),
        ((12, 12, 12), (-14, 0, 26), (240, 244, 248)),
        ((32, 22, 18), (0, 0, 36), (38, 152, 68)),
        ((36, 26, 28), (0, 0, 59), (210, 38, 38)),
        ((32, 28, 24), (0, 0, 85), (242, 200, 164)),
        ((42, 34, 18), (0, -2, 102), (130, 82, 44)),
    ]
    all_tris = []
    colored_tris = []
    for (w, d, h), (cx, cy, cz), rgb in parts:
        for tri in _make_box_tris(w, d, h, cx, cy, cz):
            all_tris.append(tri)
            colored_tris.append((tri, rgb))

    stl_path = FIXTURE_DIR / "boneco_8color_live.stl"
    _write_binary_stl(stl_path, all_tris)

    ply_path = FIXTURE_DIR / "boneco_8color.ply"
    _write_colored_ply(ply_path, colored_tris)

    # Dedicated GLB matching the exact 8-color fixture geometry
    glb_path = FIXTURE_DIR / "boneco_8color_live.glb"
    if True:
        # Convert Y-up meters (divide mm by 1000, map (x,y,z)->(x,z,-y))
        pos_data = bytearray()
        col_data = bytearray()
        min_v = [1e9, 1e9, 1e9]
        max_v = [-1e9, -1e9, -1e9]
        for tri, (r, g, b) in colored_tris:
            lin = [pow(c / 255.0, 2.2) for c in (r, g, b)]
            for vx, vy, vz in tri:
                gx, gy, gz = vx / 1000.0, vz / 1000.0, -vy / 1000.0
                pos_data.extend(struct.pack("<fff", gx, gy, gz))
                col_data.extend(struct.pack("<fff", *lin))
                for k, val in enumerate((gx, gy, gz)):
                    min_v[k] = min(min_v[k], val)
                    max_v[k] = max(max_v[k], val)
        vert_count = len(colored_tris) * 3
        bin_chunk = bytes(pos_data + col_data)
        while len(bin_chunk) % 4 != 0:
            bin_chunk += b"\x00"
        gltf = {
            "asset": {"version": "2.0"},
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}}]}],
            "buffers": [{"byteLength": len(bin_chunk)}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_data)},
                {"buffer": 0, "byteOffset": len(pos_data), "byteLength": len(col_data)},
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": vert_count, "type": "VEC3", "min": min_v, "max": max_v},
                {"bufferView": 1, "componentType": 5126, "count": vert_count, "type": "VEC3"},
            ],
        }
        json_bytes = json.dumps(gltf).encode("utf-8")
        while len(json_bytes) % 4 != 0:
            json_bytes += b" "
        total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunk)
        glb = bytearray()
        glb.extend(struct.pack("<III", 0x46546C67, 2, total_len))
        glb.extend(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        glb.extend(json_bytes)
        glb.extend(struct.pack("<II", len(bin_chunk), 0x004E4942))
        glb.extend(bin_chunk)
        glb_path.write_bytes(glb)

    return glb_path, stl_path, ply_path, len(all_tris)


class MockState:
    stock_controls = []
    stock_uploads = []
    tcp_commands = []
    moonraker_gcodes = []
    moonraker_uploads = []


STATE = MockState()


class StockHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        if self.path == "/detail":
            self._send_json(
                {
                    "code": 0,
                    "detail": {
                        "name": "AD5X Live Mock",
                        "firmwareVersion": "1.2.1-stock",
                        "status": "printing" if STATE.stock_uploads else "ready",
                        "rightTemp": 214.8,
                        "rightTargetTemp": 215,
                        "platTemp": 55.1,
                        "platTargetTemp": 55,
                        "coolingFanSpeed": 128,
                        "lightStatus": "open",
                        "printProgress": 0.12 if STATE.stock_uploads else 0,
                        "printLayer": 4 if STATE.stock_uploads else 0,
                        "targetPrintLayer": 40 if STATE.stock_uploads else 0,
                        "printFileName": "chibi.gcode.3mf" if STATE.stock_uploads else "",
                        "matlStationInfo": {
                            "slotCnt": 4,
                            "currentSlot": 1,
                            "slotInfos": [
                                {"slotId": 1, "hasFilament": True, "materialName": "HS-PLA", "materialColor": "#ef4444;0"},
                                {"slotId": 2, "hasFilament": True, "materialName": "PLA", "materialColor": "#22c55e;0"},
                                {"slotId": 3, "hasFilament": True, "materialName": "PLA", "materialColor": "#eab308"},
                                {"slotId": 4, "hasFilament": True, "materialName": "PLA", "materialColor": "#1f2329"},
                            ],
                        },
                    },
                }
            )
            return
        if self.path == "/control":
            parsed = json.loads(body.decode("utf-8"))
            STATE.stock_controls.append(parsed.get("payload"))
            self._send_json({"code": 0, "message": "ok"})
            return
        if self.path == "/uploadGcode":
            STATE.stock_uploads.append(
                {
                    "content_type": self.headers.get("Content-Type", ""),
                    "file_size": self.headers.get("fileSize", ""),
                    "use_matl_station": self.headers.get("useMatlStation", ""),
                    "gcode_tool_cnt": self.headers.get("gcodeToolCnt", ""),
                    "material_mappings_b64": self.headers.get("materialMappings", ""),
                    "body": body,
                }
            )
            self._send_json({"code": 0, "message": "Upload ok"})
            return
        if self.path == "/gcodeList":
            self._send_json({"code": 0, "gcodeList": ["teste.gcode.3mf"]})
            return
        self._send_json({"code": 0, "message": "ok"})


class MoonrakerHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if "save_variables" in self.path:
            self._send_json(
                {
                    "result": {
                        "status": {
                            "save_variables": {
                                "variables": {
                                    "current_tool": 2,
                                    "ifs_material_1": "HS-PLA",
                                    "ifs_color_1": "#00b36b",
                                    "ifs_material_2": "PLA",
                                    "ifs_color_2": "#f8fafc",
                                    "ifs_material_3": "PETG",
                                    "ifs_color_3": "#38bdf8",
                                    "ifs_material_4": "PLA",
                                    "ifs_color_4": "#f97316",
                                }
                            }
                        }
                    }
                }
            )
            return
        if self.path.startswith("/printer/objects/query"):
            self._send_json(
                {
                    "result": {
                        "status": {
                            "extruder": {"temperature": 220.4, "target": 220},
                            "heater_bed": {"temperature": 60.2, "target": 60},
                            "print_stats": {
                                "state": "printing" if STATE.moonraker_uploads else "standby",
                                "filename": "zmod_test.gcode.3mf" if STATE.moonraker_uploads else "",
                                "info": {"current_layer": 8 if STATE.moonraker_uploads else 0, "total_layer": 50},
                            },
                            "virtual_sdcard": {"progress": 0.16 if STATE.moonraker_uploads else 0},
                            "fan": {"speed": 0.5},
                        }
                    }
                }
            )
            return
        self._send_json({"result": "ok"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        if self.path == "/printer/gcode/script":
            STATE.moonraker_gcodes.append(json.loads(body.decode("utf-8")).get("script", ""))
            self._send_json({"result": "ok"})
            return
        if self.path == "/server/files/upload":
            STATE.moonraker_uploads.append({"content_type": self.headers.get("Content-Type", ""), "body": body})
            self._send_json({"item": {"path": "uploaded.gcode.3mf"}, "print_started": True})
            return
        self._send_json({"result": "ok"})


class Tcp8899Handler(socketserver.BaseRequestHandler):
    def handle(self):
        data = self.request.recv(4096).decode("utf-8", errors="replace").strip()
        STATE.tcp_commands.append(data)
        if data.startswith("~M115"):
            self.request.sendall(b"CMD M115 Received.\r\nMachine Type: Flashforge AD5X Mock\r\nok\r\n")
        elif data.startswith("~M105"):
            self.request.sendall(b"CMD M105 Received.\r\nT0:214.0/215.0 B:55.0/55.0\r\nok\r\n")
        else:
            self.request.sendall(b"CMD Received.\r\nok\r\n")


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def _post_multipart(url: str, field: str, filename: str, data: bytes, fields: dict[str, str]):
    boundary = "----BambOrcaPyTest"
    buf = io.BytesIO()
    for k, v in fields.items():
        buf.write(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    buf.write(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\n"
        f"Content-Type: application/octet-stream\r\n\r\n".encode()
    )
    buf.write(data)
    buf.write(f"\r\n--{boundary}--\r\n".encode())
    req = urllib.request.Request(
        url,
        data=buf.getvalue(),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def test_ai_worker_direct(ply_path: Path, stl_path: Path, expected_tris: int):
    print("[LIVE] Verifying AI Worker /health & /segment directly...")
    with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=10) as r:
        h = json.loads(r.read().decode("utf-8"))
    assert h["online"] is True, f"AI worker health failed: {h}"

    res_ply = _post_multipart(
        "http://127.0.0.1:8765/segment",
        "file",
        ply_path.name,
        ply_path.read_bytes(),
        {"num_parts": "8", "num_ifs_colors": "4", "backend": "auto"},
    )
    assert res_ply["ok"] is True
    ply_tris = sum(len(reg["triangleIndices"]) for reg in res_ply["regions"])
    assert ply_tris == expected_tris, f"PLY tri mismatch: {ply_tris} != {expected_tris}"
    ply_colors = {reg["colorHex"] for reg in res_ply["regions"]}
    assert len(ply_colors) >= 4, f"Expected real PLY colors preserved, got: {ply_colors}"
    assert res_ply.get("estimatedConfidencePct", 0) >= 60, f"Unexpected low confidence: {res_ply}"
    print(
        f"[LIVE] AI Worker PLY PASS: {len(res_ply['regions'])} regions, {ply_tris} tris, "
        f"conf={res_ply.get('estimatedConfidencePct')}%, islands={res_ply.get('removedMicroIslands')}, colors={sorted(ply_colors)[:6]}"
    )

    # Locked palette_hex test with shadowed per-face RGB (8 boxes = 12 tris each)
    palette = ["#18181c", "#ebbe14", "#d72a2a", "#f0f4f8", "#269844", "#d22626", "#f2c8a4", "#82522c"]
    base_parts = [
        ((56, 56, 6), (0, 0, 3), (24, 24, 28), 0),
        ((18, 22, 16), (-14, 0, 14), (235, 190, 20), 1),
        ((18, 22, 16), (14, 0, 14), (215, 42, 42), 2),
        ((12, 12, 12), (-14, 0, 26), (240, 244, 248), 3),
        ((32, 22, 18), (0, 0, 36), (38, 152, 68), 4),
        ((36, 26, 28), (0, 0, 59), (210, 38, 38), 5),
        ((32, 28, 24), (0, 0, 85), (242, 200, 164), 6),
        ((42, 34, 18), (0, -2, 102), (130, 82, 44), 7),
    ]
    shadow_tris = []
    gt_cls = []
    for (w, d, h), (cx, cy, cz), (r, g, b), cid in base_parts:
        for idx_t, tri in enumerate(_make_box_tris(w, d, h, cx, cy, cz)):
            # Apply strong ±28% shading to verify CIE-Lab shadow tolerance
            shade = 0.72 + 0.56 * ((idx_t % 5) / 4.0)
            srgb = (
                min(255, max(0, int(r * shade))),
                min(255, max(0, int(g * shade))),
                min(255, max(0, int(b * shade))),
            )
            shadow_tris.append((tri, srgb))
            gt_cls.append(cid)
    shadow_ply = FIXTURE_DIR / "boneco_shadowed_8color.ply"
    _write_colored_ply(shadow_ply, shadow_tris)
    res_pal = _post_multipart(
        "http://127.0.0.1:8765/segment",
        "file",
        shadow_ply.name,
        shadow_ply.read_bytes(),
        {"num_parts": "8", "num_ifs_colors": "4", "backend": "auto", "palette_hex": ",".join(palette)},
    )
    assert res_pal["ok"] is True
    correct = 0
    for reg in res_pal["regions"]:
        counts = {}
        for ti in reg["triangleIndices"]:
            c = gt_cls[ti]
            counts[c] = counts.get(c, 0) + 1
        correct += max(counts.values()) if counts else 0
    acc = correct / len(gt_cls)
    assert acc >= 0.80, f"Expected shadowed PLY locked-palette accuracy >= 80%, got {acc*100:.1f}%"
    assert res_pal.get("estimatedConfidencePct", 0) >= 75, f"Expected confidence >= 75%, got {res_pal.get('estimatedConfidencePct')}"
    print(f"[LIVE] AI Worker Shadowed PLY + Locked Palette PASS: acc={acc*100:.1f}%, conf={res_pal.get('estimatedConfidencePct')}%")

    res_stl = _post_multipart(
        "http://127.0.0.1:8765/segment",
        "file",
        stl_path.name,
        stl_path.read_bytes(),
        {"num_parts": "6", "num_ifs_colors": "4", "backend": "auto"},
    )
    assert res_stl["ok"] is True
    stl_tris = sum(len(reg["triangleIndices"]) for reg in res_stl["regions"])
    assert stl_tris == expected_tris, f"STL tri mismatch: {stl_tris} != {expected_tris}"
    print(f"[LIVE] AI Worker STL PASS: {len(res_stl['regions'])} regions, {stl_tris} tris")


def main():
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    glb_path, stl_path, ply_path, expected_tris = ensure_fixtures()
    assert PHOTO_PATH.exists(), f"Missing real reference photo: {PHOTO_PATH}"
    assert AI_VENV_PYTHON.exists(), f"Missing AI venv python: {AI_VENV_PYTHON}"

    # Start AI worker
    ai_proc = subprocess.Popen(
        [str(AI_VENV_PYTHON), str(REPO_ROOT / "ai-segmenter" / "server.py")],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )

    # Start mock AD5X Stock 8898, TCP 8899, Moonraker 7125
    stock_srv = http.server.ThreadingHTTPServer(("127.0.0.1", STOCK_PORT), StockHandler)
    moon_srv = http.server.ThreadingHTTPServer(("127.0.0.1", MOONRAKER_PORT), MoonrakerHandler)
    tcp_srv = ReusableTCPServer(("127.0.0.1", TCP_PORT), Tcp8899Handler)
    for srv in (stock_srv, moon_srv, tcp_srv):
        threading.Thread(target=srv.serve_forever, daemon=True).start()

    electron_proc = None
    tmp_user_data = tempfile.mkdtemp(prefix="bamborca-electron-userdata-")
    page_errors = []
    console_errors = []

    try:
        # Wait for AI worker health
        for _ in range(40):
            try:
                with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=1) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.25)
        else:
            raise RuntimeError("AI Worker did not come online on 127.0.0.1:8765")

        test_ai_worker_direct(ply_path, stl_path, expected_tris)

        # Launch actual built Electron desktop app headless under xvfb-run with CDP
        electron_bin = str(REPO_ROOT / "node_modules" / ".bin" / "electron")
        env = os.environ.copy()
        env.pop("VITE_DEV_SERVER_URL", None)
        electron_proc = subprocess.Popen(
            [
                "xvfb-run",
                "-a",
                electron_bin,
                ".",
                "--no-sandbox",
                "--disable-gpu-sandbox",
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--enable-unsafe-swiftshader",
                "--ignore-gpu-blocklist",
                f"--remote-debugging-port={CDP_PORT}",
                f"--user-data-dir={tmp_user_data}",
                "--window-size=1440,900",
            ],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )

        # Wait for Electron CDP endpoint
        for _ in range(60):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=1) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.3)
        else:
            out = ""
            if electron_proc.poll() is not None and electron_proc.stdout:
                out = electron_proc.stdout.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"Electron CDP endpoint did not start on :{CDP_PORT}. Output:\n{out}")

        with sync_playwright() as p:
            browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{CDP_PORT}")
            ctx = browser.contexts[0]
            page = ctx.pages[0] if ctx.pages else ctx.wait_for_event("page", timeout=15000)
            page.set_viewport_size({"width": 1366, "height": 768})
            page.wait_for_load_state("domcontentloaded")
            page.wait_for_timeout(1200)

            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "console",
                lambda msg: console_errors.append(msg.text)
                if msg.type == "error" and "19999" not in msg.text and "ECONNREFUSED" not in msg.text
                else None,
            )

            # Flow 1: Verify real Electron preload bridge
            print("[LIVE] Flow 1: Verifying Electron desktop IPC bridge...")
            is_desktop = page.evaluate("() => Boolean(window.electronAPI && window.electronAPI.isDesktop)")
            assert is_desktop is True, "Expected window.electronAPI.isDesktop === true inside built Electron app!"
            saved = page.evaluate("() => window.electronAPI.saveLocalStore('smoke_k', { ok: 1 })")
            loaded = page.evaluate("() => window.electronAPI.loadLocalStore('smoke_k')")
            assert saved is True and loaded == {"ok": 1}, f"Store IPC failed: {saved} {loaded}"
            page.screenshot(path=str(SHOT_DIR / "01_electron_launch.png"))

            # Flow 2: Import 8-color GLB -> Run live Python AI Worker via Electron IPC -> Multi-Plate Switcher
            print("[LIVE] Flow 2: 8-color GLB -> live AI Worker IPC -> Multi-Plates...")
            hidden_model_input = page.locator("input[accept*='.glb']")
            hidden_model_input.set_input_files(str(glb_path))
            page.wait_for_timeout(1000)

            seg_aside = page.locator("aside").filter(has_text="Assistente Multicor")
            # Go back to step 1 and run real AI Worker (neural_gpu)
            page.get_by_role("button", name="1. Analisar").click()
            page.get_by_role("button", name="Avançado (Motor / RTX 3060 GPU)").click()
            seg_aside.locator("select").first.select_option("neural_gpu")
            page.get_by_role("button", name="Testar").click()
            page.wait_for_timeout(800)
            assert "spectral_cuda" in seg_aside.inner_text() or "hunyuan" in seg_aside.inner_text(), (
                f"Expected AI worker online in Electron UI: {seg_aside.inner_text()}"
            )
            page.get_by_role("button", name="Rodar com opções avançadas").click()
            page.wait_for_timeout(1200)
            page.screenshot(path=str(SHOT_DIR / "02_electron_ai_worker_step2.png"))

            # Step 3 -> Gerar e Fatiar Mesa 1
            page.get_by_role("button", name="Próximo: Gerar e Fatiar").click()
            page.wait_for_timeout(400)
            seg_aside.locator("button", has_text="Gerar").filter(has_text="peças").first.click()
            page.wait_for_timeout(1600)
            assert "Visualizar" in page.locator("header").inner_text()
            assert "Guardião AD5X" in page.locator("aside").first.inner_text(), "Expected Guardião AD5X pre-flight card in Preview!"
            page.get_by_role("button", name="Preparar").click()
            page.wait_for_timeout(600)
            assert page.locator("[data-plate-btn='2']").count() > 0, "Expected multi-plate switcher button for Mesa 2!"
            page.locator("[data-plate-btn='1']").click()
            page.wait_for_timeout(300)
            page.locator("[data-plate-btn='2']").click()
            page.wait_for_timeout(300)
            page.locator("[data-plate-btn='1']").click()
            page.wait_for_timeout(400)
            page.screenshot(path=str(SHOT_DIR / "03_electron_multiplate.png"))

            # Flow 3: Colorless STL + user's real photo -> Vertex Colors -> multi-plate
            print("[LIVE] Flow 3: Colorless STL + real reference photo -> Vertex Colors...")
            hidden_model_input.set_input_files(str(stl_path))
            page.wait_for_timeout(700)
            if seg_aside.count() == 0:
                page.locator("#btn-auto-segment").click()
                page.wait_for_timeout(400)
            img_input = page.locator("input[accept*='image/png']")
            img_input.set_input_files(str(PHOTO_PATH))
            page.wait_for_timeout(500)
            page.get_by_role("button", name="Aplicar foto e analisar").click()
            page.wait_for_timeout(900)
            aside_txt = seg_aside.inner_text()
            assert "partes →" in aside_txt, f"Expected real-photo segmentation result, got: {aside_txt}"
            page.screenshot(path=str(SHOT_DIR / "04_electron_real_photo_segments.png"))

            # Ensure a sliced result exists before opening Dispositivo tab
            page.get_by_role("button", name="Fatiar Mesa").click()
            page.wait_for_timeout(1000)

            # Flow 4: Dispositivo tab -> Live Stock 8898 + TCP 8899 + Auto-Map + Multipart uploadGcode
            print("[LIVE] Flow 4: Live mock AD5X Stock 8898 & TCP 8899...")
            page.get_by_role("button", name="Dispositivo").click()
            page.wait_for_timeout(400)
            sim_checkbox = page.locator("label", has_text="Simulação").locator("input[type='checkbox']")
            if sim_checkbox.is_checked():
                sim_checkbox.uncheck()
            page.locator("label", has_text="IP da AD5X na Rede Local").locator("input").fill("127.0.0.1")
            page.get_by_role("spinbutton", name="Porta").fill(str(STOCK_PORT))
            page.locator("label", has_text="Número de Série").locator("input").fill("SN-LIVE-01")
            page.locator("label", has_text="Check Code").locator("input").fill("123456")
            page.get_by_role("button", name="Conectar").click()
            page.wait_for_timeout(700)

            body_txt = page.locator("main").inner_text()
            assert "214.8°" in body_txt and "55.1°" in body_txt, f"Expected live Stock temps, got: {body_txt[:500]}"
            assert "HS-PLA" in body_txt, "Expected IFS Bay 1 HS-PLA loaded"

            page.get_by_role("button", name="Ler IFS da AD5X → Fatiador").click()
            page.get_by_role("button", name="PLA (215°/55°)").click()
            page.get_by_role("button", name="Esfriar (0°)").click()
            page.get_by_role("button", name="Home (G28)").click()
            page.locator("button[title='Carregar Bay 1']").click()
            page.wait_for_timeout(500)

            # Console TCP 8899 command
            page.locator("input[placeholder*='~M115']").fill("~M115")
            page.get_by_role("button", name="Enviar", exact=True).click()
            page.wait_for_timeout(500)

            assert any(c.get("cmd") == "temperatureCtl_cmd" and c["args"]["rightNozzle"] == 215 for c in STATE.stock_controls), STATE.stock_controls
            assert any(c.get("cmd") == "temperatureCtl_cmd" and c["args"]["rightNozzle"] == -100 for c in STATE.stock_controls), STATE.stock_controls
            assert any(c.get("cmd") == "homingCtrl_cmd" for c in STATE.stock_controls), STATE.stock_controls
            assert any(c.get("cmd") == "ms_cmd" and c["args"]["action"] == 0 for c in STATE.stock_controls), STATE.stock_controls
            assert any("~M115" in cmd for cmd in STATE.tcp_commands), f"TCP 8899 missed ~M115: {STATE.tcp_commands}"

            # Auto-Mapear Cores + Enviar e Imprimir (.gcode.3mf)
            page.get_by_role("button", name="Auto-Mapear Cores").click()
            page.get_by_role("button", name="Enviar e Imprimir (.gcode.3mf)").click()
            for _ in range(30):
                if len(STATE.stock_uploads) >= 1:
                    break
                page.wait_for_timeout(200)
            assert len(STATE.stock_uploads) == 1, (
                f"Expected 1 Stock multipart upload, got {len(STATE.stock_uploads)}. "
                f"page_errors={page_errors}, console_errors={console_errors}, "
                f"main={page.locator('main').inner_text()[:800]}"
            )
            up = STATE.stock_uploads[0]
            assert "multipart/form-data; boundary=" in up["content_type"]
            assert b'name="gcodeFile"' in up["body"]
            decoded = json.loads(base64.b64decode(up["material_mappings_b64"]).decode("utf-8"))
            assert len(decoded) >= 1
            assert "Nenhum trabalho enviado" not in page.locator("main").inner_text()
            page.locator("main .overflow-y-auto").first.evaluate("el => el.scrollTop = 0")
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOT_DIR / "05_electron_device_stock_live.png"))

            # Flow 5: Z-Mod / Moonraker 7125 live connection + macro + upload
            print("[LIVE] Flow 5: Live mock Z-Mod / Moonraker 7125...")
            page.get_by_role("button", name="Z-Mod / Moonraker (7125)").click()
            page.wait_for_timeout(200)
            page.get_by_role("spinbutton", name="Porta").fill(str(MOONRAKER_PORT))
            page.get_by_role("button", name="Conectar").click()
            page.wait_for_timeout(700)
            mtxt = page.locator("main").inner_text()
            assert "220.4°" in mtxt and "60.2°" in mtxt, f"Expected Moonraker live temps, got: {mtxt[:500]}"
            assert "PETG" in mtxt, "Expected Z-Mod save_variables Bay 3 PETG"

            page.get_by_role("button", name="Zerar Poop do Firmware (Nopoop)").click()
            page.get_by_role("button", name="Enviar e Imprimir (.gcode.3mf)").click()
            for _ in range(30):
                if len(STATE.moonraker_uploads) >= 1:
                    break
                page.wait_for_timeout(200)
            assert "SAVE_ZMOD_DATA USE_TRASH_ON_PRINT=0" in STATE.moonraker_gcodes
            assert len(STATE.moonraker_uploads) == 1, (
                f"Expected 1 Moonraker upload, got {len(STATE.moonraker_uploads)}. "
                f"page_errors={page_errors}, console_errors={console_errors}"
            )
            assert b".gcode.3mf" in STATE.moonraker_uploads[0]["body"]
            page.locator("main .overflow-y-auto").first.evaluate("el => el.scrollTop = 0")
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOT_DIR / "06_electron_device_moonraker_live.png"))

            # Flow 6: Offline state check
            print("[LIVE] Flow 6: Offline error state handling...")
            page.get_by_role("spinbutton", name="Porta").fill("19999")
            page.get_by_role("button", name="Conectar").click()
            page.wait_for_timeout(700)
            assert "OFFLINE" in page.locator("main").inner_text().upper(), "Expected OFFLINE badge on unreachable port!"
            page.locator("main .overflow-y-auto").first.evaluate("el => el.scrollTop = 0")
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOT_DIR / "07_electron_device_offline.png"))

            browser.close()

        assert not page_errors, f"Uncaught page errors: {page_errors}"
        assert not console_errors, f"Console errors: {console_errors}"
        print("[LIVE] ALL 6 BUILT ELECTRON + AI WORKER + AD5X PROTOCOL FLOWS PASSED! 0 errors!")
        print(f"[LIVE] Screenshots saved to {SHOT_DIR}")
    finally:
        for proc in (electron_proc, ai_proc):
            if proc is None:
                continue
            try:
                pgid = os.getpgid(proc.pid)
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                continue
            try:
                proc.wait(timeout=5)
            except Exception:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except ProcessLookupError:
                    pass
        for srv in (stock_srv, moon_srv, tcp_srv):
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:
                pass
        shutil.rmtree(tmp_user_data, ignore_errors=True)


if __name__ == "__main__":
    main()
