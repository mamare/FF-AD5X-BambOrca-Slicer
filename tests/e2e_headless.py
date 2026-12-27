#!/usr/bin/env python3
"""
Full-app headless E2E test suite for FF-AD5X BambOrca Slicer.
Runs against `bun run preview` using Playwright + Chromium (SwiftShader WebGL),
generates realistic GLB / STL / OBJ / 3MF test fixtures in /tmp/bamborca-test-fixtures/,
exercises the user's real uploaded character reference photo, verifies ZERO console/page
errors and ZERO bounding-box overlaps at 1280x720, 1366x768, and 1920x1080, and saves
screenshots for visual review.
"""

from __future__ import annotations

import json
import os
import re
import struct
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Dict, List, Tuple

from playwright.sync_api import Page, sync_playwright

REPO_DIR = Path(__file__).resolve().parent.parent
FIXTURE_DIR = Path("/tmp/bamborca-test-fixtures")
SCREENSHOT_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/"
    "jetski_remote_agents_3p_devbox/2cb6bf20-bf4c-4d09-aa5e-d9663b6a84a8/"
    "scratch/e2e_screenshots"
)
REF_PHOTO_PATH = Path(
    "/home/antigravity/upload/50d3e9a2-d876-4f86-b5ef-eb2a634d5e36/"
    "WhatsApp_Image_2026-12-01_at_10.41.20.jpeg"
)
PREVIEW_PORT = 4173
PREVIEW_URL = f"http://127.0.0.1:{PREVIEW_PORT}"


def make_box_triangles(
    cx: float, cy: float, cz: float, sx: float, sy: float, sz: float
) -> List[Tuple[Tuple[float, float, float], Tuple[float, float, float], Tuple[float, float, float]]]:
    """Returns 12 CCW triangles for an axis-aligned box centered at (cx,cy,cz)."""
    hx, hy, hz = sx / 2.0, sy / 2.0, sz / 2.0
    v = [
        (cx - hx, cy - hy, cz - hz),  # 0
        (cx + hx, cy - hy, cz - hz),  # 1
        (cx + hx, cy + hy, cz - hz),  # 2
        (cx - hx, cy + hy, cz - hz),  # 3
        (cx - hx, cy - hy, cz + hz),  # 4
        (cx + hx, cy - hy, cz + hz),  # 5
        (cx + hx, cy + hy, cz + hz),  # 6
        (cx - hx, cy + hy, cz + hz),  # 7
    ]
    faces = [
        (4, 5, 6), (4, 6, 7),  # +Z
        (1, 0, 3), (1, 3, 2),  # -Z
        (5, 1, 2), (5, 2, 6),  # +X
        (0, 4, 7), (0, 7, 3),  # -X
        (7, 6, 2), (7, 2, 3),  # +Y
        (0, 1, 5), (0, 5, 4),  # -Y
    ]
    return [(v[a], v[b], v[c]) for a, b, c in faces]


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def generate_fixtures() -> Dict[str, Path]:
    """Generates authentic GLB (8-color chibi, Y-up meter-scale), STL, OBJ, and 3MF fixtures."""
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)

    # 1) Authentic 8-color chibi figurine GLB (Y-up, ~0.12 m tall, linear COLOR_0 vertex colors)
    parts = [
        # (cx, cy, cz, sx, sy, sz, sRGB 0..255)
        (0.0, 0.003, 0.0, 0.060, 0.006, 0.060, (24, 24, 28)),      # Base preta
        (-0.013, 0.014, 0.0, 0.018, 0.016, 0.022, (235, 190, 20)), # Bota amarela
        (0.013, 0.014, 0.0, 0.018, 0.016, 0.022, (215, 42, 42)),   # Bota vermelha
        (-0.013, 0.027, 0.0, 0.012, 0.012, 0.012, (240, 244, 248)),# Meia branca
        (0.013, 0.027, 0.0, 0.012, 0.012, 0.012, (240, 244, 248)), # Meia branca
        (0.0, 0.040, 0.0, 0.032, 0.018, 0.022, (38, 152, 68)),     # Shorts verde
        (0.0, 0.063, 0.0, 0.038, 0.028, 0.026, (210, 38, 38)),     # Moletom vermelho
        (0.0, 0.089, 0.0, 0.034, 0.024, 0.028, (242, 200, 164)),   # Rosto pele
        (0.0, 0.106, -0.002, 0.044, 0.018, 0.034, (130, 82, 44)),  # Cabelo castanho
        (0.0, 0.112, 0.011, 0.028, 0.010, 0.016, (240, 220, 120)), # Franja loira
    ]

    pos_floats: List[float] = []
    col_floats: List[float] = []
    min_p = [1e9, 1e9, 1e9]
    max_p = [-1e9, -1e9, -1e9]

    for cx, cy, cz, sx, sy, sz, (r, g, b) in parts:
        lr, lg, lb = srgb_to_linear(r / 255.0), srgb_to_linear(g / 255.0), srgb_to_linear(b / 255.0)
        for tri in make_box_triangles(cx, cy, cz, sx, sy, sz):
            for vx, vy, vz in tri:
                pos_floats.extend([vx, vy, vz])
                col_floats.extend([lr, lg, lb])
                min_p[0] = min(min_p[0], vx)
                min_p[1] = min(min_p[1], vy)
                min_p[2] = min(min_p[2], vz)
                max_p[0] = max(max_p[0], vx)
                max_p[1] = max(max_p[1], vy)
                max_p[2] = max(max_p[2], vz)

    vert_count = len(pos_floats) // 3
    pos_bytes = struct.pack(f"<{len(pos_floats)}f", *pos_floats)
    col_bytes = struct.pack(f"<{len(col_floats)}f", *col_floats)
    bin_blob = pos_bytes + col_bytes
    while len(bin_blob) % 4 != 0:
        bin_blob += b"\x00"

    gltf_json = {
        "asset": {"version": "2.0", "generator": "BambOrca Headless Fixture"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "boneco_1_chibi"}],
        "materials": [{"pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.6}}],
        "meshes": [
            {
                "name": "boneco_1_chibi",
                "primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}, "material": 0, "mode": 4}],
            }
        ],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_bytes), "byteLength": len(col_bytes), "target": 34962},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": vert_count,
                "type": "VEC3",
                "min": min_p,
                "max": max_p,
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": vert_count,
                "type": "VEC3",
            },
        ],
    }

    json_bytes = json.dumps(gltf_json, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    glb_path = FIXTURE_DIR / "boneco_1_chibi_8color.glb"
    with open(glb_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_len))
        f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        f.write(json_bytes)
        f.write(struct.pack("<I4s", len(bin_blob), b"BIN\x00"))
        f.write(bin_blob)

    # 2) Colorless binary STL figurine silhouette (Z-up in mm)
    stl_tris = []
    for cx, cz, cy, sx, sz, sy, _ in parts:
        stl_tris.extend(
            make_box_triangles(cx * 1000, cy * 1000, cz * 1000, sx * 1000, sy * 1000, sz * 1000)
        )
    stl_path = FIXTURE_DIR / "boneco_sem_cor.stl"
    with open(stl_path, "wb") as f:
        f.write(b"Colorless Chibi STL Fixture".ljust(80, b"\x00"))
        f.write(struct.pack("<I", len(stl_tris)))
        for p0, p1, p2 in stl_tris:
            f.write(struct.pack("<12fH", 0.0, 0.0, 0.0, *p0, *p1, *p2, 0))

    # 3) Mechanical OBJ mesh (base plate + raised boss)
    obj_tris = make_box_triangles(0, 0, 5, 40, 40, 10) + make_box_triangles(0, 0, 15, 20, 20, 10)
    obj_lines = ["# Mechanical fixture"]
    idx = 1
    for p0, p1, p2 in obj_tris:
        for vx, vy, vz in (p0, p1, p2):
            obj_lines.append(f"v {vx:.3f} {vy:.3f} {vz:.3f}")
        obj_lines.append(f"f {idx} {idx+1} {idx+2}")
        idx += 3
    obj_path = FIXTURE_DIR / "peca_mecanica.obj"
    obj_path.write_text("\n".join(obj_lines), encoding="utf-8")

    # 4) Multi-object 3MF archive
    tmf_tris = make_box_triangles(-15, 0, 8, 22, 22, 16) + make_box_triangles(15, 0, 12, 18, 18, 24)
    verts_xml = []
    tris_xml = []
    vid = 0
    for p0, p1, p2 in tmf_tris:
        for vx, vy, vz in (p0, p1, p2):
            verts_xml.append(f'<vertex x="{vx:.3f}" y="{vy:.3f}" z="{vz:.3f}"/>')
        tris_xml.append(f'<triangle v1="{vid}" v2="{vid+1}" v3="{vid+2}"/>')
        vid += 3
    model_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>{''.join(verts_xml)}</vertices>
        <triangles>{''.join(tris_xml)}</triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1"/></build>
</model>"""
    tmf_path = FIXTURE_DIR / "multi_objeto.3mf"
    with zipfile.ZipFile(tmf_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
            "</Types>",
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="r1" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
            "</Relationships>",
        )
        zf.writestr("3D/3dmodel.model", model_xml)

    return {"glb": glb_path, "stl": stl_path, "obj": obj_path, "3mf": tmf_path}


def wait_for_server(url: str, timeout_s: float = 20.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Preview server did not start at {url} within {timeout_s}s")


def assert_no_layout_overlaps(page: Page, label: str, check_tool: str | None = None) -> None:
    """Programmatically asserts zero horizontal/vertical overlaps across header, sidebars, viewport, toolbar, and context bar."""
    result = page.evaluate(
        """(checkTool) => {
            const issues = [];
            const header = document.querySelector('header');
            if (header && header.scrollWidth > header.clientWidth + 2) {
                issues.push(`TitleBar horizontal overflow: scrollWidth=${header.scrollWidth} > clientWidth=${header.clientWidth}`);
            }

            const asides = Array.from(document.querySelectorAll('main > aside'));
            const canvas = document.querySelector('main canvas');
            const vp = canvas ? canvas.parentElement?.parentElement : null;

            if (asides.length >= 1 && vp) {
                const leftRect = asides[0].getBoundingClientRect();
                const vpRect = vp.getBoundingClientRect();
                if (leftRect.right > vpRect.left + 1.5) {
                    issues.push(`Left sidebar overlaps viewport: left.right=${leftRect.right.toFixed(1)} > vp.left=${vpRect.left.toFixed(1)}`);
                }
                if (asides.length >= 2) {
                    const rightRect = asides[1].getBoundingClientRect();
                    if (vpRect.right > rightRect.left + 1.5) {
                        issues.push(`Viewport overlaps right panel: vp.right=${vpRect.right.toFixed(1)} > right.left=${rightRect.left.toFixed(1)}`);
                    }
                    if (rightRect.right > window.innerWidth + 2) {
                        issues.push(`Right panel clips viewport edge: right.right=${rightRect.right.toFixed(1)} > winW=${window.innerWidth}`);
                    }
                }
            }

            if (vp) {
                const vpRect = vp.getBoundingClientRect();
                const importBtn = document.getElementById('btn-import-model');
                const toolbar = importBtn ? importBtn.parentElement : null;
                if (toolbar) {
                    const tbRect = toolbar.getBoundingClientRect();
                    if (tbRect.left < vpRect.left - 1 || tbRect.right > vpRect.right + 1) {
                        issues.push(`Top toolbar overflows viewport horizontally: tb=[${tbRect.left.toFixed(1)}, ${tbRect.right.toFixed(1)}] vs vp=[${vpRect.left.toFixed(1)}, ${vpRect.right.toFixed(1)}]`);
                    }
                    if (checkTool) {
                        const ctxBar = document.querySelector(`[data-context-bar="${checkTool}"]`);
                        if (!ctxBar) {
                            issues.push(`Missing context bar for tool=${checkTool}`);
                        } else {
                            const cbRect = ctxBar.getBoundingClientRect();
                            if (tbRect.bottom > cbRect.top + 1) {
                                issues.push(`Toolbar overlaps context bar (${checkTool}): tb.bottom=${tbRect.bottom.toFixed(1)} > cb.top=${cbRect.top.toFixed(1)}`);
                            }
                            if (cbRect.left < vpRect.left - 1 || cbRect.right > vpRect.right + 1) {
                                issues.push(`Context bar (${checkTool}) overflows viewport horizontally: cb=[${cbRect.left.toFixed(1)}, ${cbRect.right.toFixed(1)}] vs vp=[${vpRect.left.toFixed(1)}, ${vpRect.right.toFixed(1)}]`);
                            }
                        }
                    }
                }
            }
            if (vp) {
                const camBar = document.querySelector('[data-testid="camera-controls-bar"]');
                const playBar = document.querySelector('[data-testid="preview-playback-bar"]');
                if (camBar && playBar) {
                    const cr = camBar.getBoundingClientRect();
                    const pr = playBar.getBoundingClientRect();
                    const horizOverlap = !(cr.right <= pr.left + 2 || pr.right <= cr.left + 2);
                    const vertOverlap = !(cr.bottom <= pr.top + 2 || pr.bottom <= cr.top + 2);
                    if (horizOverlap && vertOverlap) {
                        issues.push(`Camera bar overlaps preview playback bar: cam=[${cr.left.toFixed(1)},${cr.top.toFixed(1)},${cr.right.toFixed(1)},${cr.bottom.toFixed(1)}] play=[${pr.left.toFixed(1)},${pr.top.toFixed(1)},${pr.right.toFixed(1)},${pr.bottom.toFixed(1)}]`);
                    }
                }
            }
            return issues;
        }""",
        check_tool,
    )
    if result:
        raise AssertionError(f"Layout overlap issues [{label}]:\n  - " + "\n  - ".join(result))


def wait_for_canvas_frame(page: Page, ms: int = 350) -> None:
    page.wait_for_timeout(ms)


def main() -> int:
    fixtures = generate_fixtures()
    assert REF_PHOTO_PATH.exists(), f"Missing reference photo: {REF_PHOTO_PATH}"

    bun_bin = os.path.expanduser("~/.bun/bin/bun")
    if not os.path.exists(bun_bin):
        bun_bin = "bun"

    env = os.environ.copy()
    env["PATH"] = f"{os.path.expanduser('~/.bun/bin')}:{env.get('PATH', '')}"

    server = subprocess.Popen(
        [bun_bin, "run", "preview", "--port", str(PREVIEW_PORT), "--host", "127.0.0.1"],
        cwd=str(REPO_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )

    page_errors: List[str] = []
    console_errors: List[str] = []
    console_warnings: List[str] = []

    try:
        wait_for_server(PREVIEW_URL, timeout_s=20.0)
        print(f"[E2E] Preview server ready at {PREVIEW_URL}")

        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                ],
            )
            context = browser.new_context(viewport={"width": 1280, "height": 720})
            page = context.new_page()

            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "console",
                lambda msg: (
                    console_errors.append(msg.text)
                    if msg.type == "error"
                    else console_warnings.append(msg.text)
                    if msg.type == "warning"
                    else None
                ),
            )

            # Initial load at 1280x720 (Agent drawer starts closed for full-width 3D bed!)
            page.goto(PREVIEW_URL, wait_until="networkidle")
            wait_for_canvas_frame(page, 600)
            assert page.get_by_text("Agente AD5X Open-Source").count() == 0, "Agent drawer should start closed on launch"
            assert_no_layout_overlaps(page, "initial-1280x720")

            # Click the default model row in PrepareSidebar so it is selected
            page.locator("aside section").nth(1).locator("div.cursor-pointer").first.click()
            wait_for_canvas_frame(page, 250)

            # FLOW A: Orca shortcuts, overlap check across ALL context bars at 1280x720, Undo/Redo, Cut, Preview
            print("[E2E] Flow A: Shortcuts, context bars, Undo/Redo, Cut, Preview...")
            for key, tool in [
                ("t", "move"),
                ("r", "rotate"),
                ("s", "scale"),
                ("f", "lay_on_face"),
                ("c", "cut"),
                ("n", "paint"),
            ]:
                page.keyboard.press(key)
                wait_for_canvas_frame(page, 180)
                assert_no_layout_overlaps(page, f"tool-{tool}-1280x720", check_tool=tool)
                if tool == "move":
                    page.screenshot(path=str(SCREENSHOT_DIR / "01_prepare_1280.png"))
                if tool == "paint":
                    page.screenshot(path=str(SCREENSHOT_DIR / "02_prepare_paint_1280.png"))

            # Escape closes active tool
            page.keyboard.press("Escape")
            wait_for_canvas_frame(page, 150)
            assert page.locator("[data-context-bar]").count() == 0, "Escape did not close active tool"

            # Scale via exact Altura Z (mm) to 20mm (keeps cut halves inside 220x220 bed) + Undo / Redo
            page.keyboard.press("s")
            wait_for_canvas_frame(page, 150)
            height_input = page.locator('input[aria-label="Altura Z (mm)"]')
            orig_h = height_input.input_value()
            height_input.fill("20")
            height_input.blur()
            wait_for_canvas_frame(page, 250)
            assert "20.0" in page.content() or height_input.input_value() == "20", "Altura Z scaling failed"
            page.wait_for_timeout(320)
            page.keyboard.press("Control+z")
            wait_for_canvas_frame(page, 250)
            assert height_input.input_value() != "20" or orig_h == "20", "Ctrl+Z Undo did not revert scale"
            page.keyboard.press("Control+y")
            wait_for_canvas_frame(page, 250)
            assert height_input.input_value() == "20", f"Ctrl+Y Redo did not restore 20 (got {height_input.input_value()})"

            # Quick Rotate +90° Z and 0° reset
            page.keyboard.press("r")
            wait_for_canvas_frame(page, 150)
            page.get_by_role("button", name="+90° Z").click()
            wait_for_canvas_frame(page, 150)
            page.get_by_role("button", name="0°", exact=True).click()
            wait_for_canvas_frame(page, 150)

            # Cut Z -> 2 objects
            page.keyboard.press("c")
            wait_for_canvas_frame(page, 150)
            page.get_by_role("button", name="Executar Corte (Base + Topo)").click()
            wait_for_canvas_frame(page, 350)
            assert "objetos na mesa (2)" in (page.locator("aside").first.text_content() or "").lower(), "Cut did not create 2 objects"

            # Slice & inspect Preview at 1366x768
            page.set_viewport_size({"width": 1366, "height": 768})
            wait_for_canvas_frame(page, 250)
            page.locator("#btn-slice-plate").click()
            page.wait_for_selector("text=Resumo do Fatiamento AD5X", timeout=15000)
            wait_for_canvas_frame(page, 500)
            assert_no_layout_overlaps(page, "preview-1366x768")
            page.get_by_text("Inspecionar G-code").click()
            wait_for_canvas_frame(page, 150)
            for label in ["Tipo", "IFS", "Veloc."]:
                page.get_by_role("button", name=label, exact=True).click()
                wait_for_canvas_frame(page, 120)
            page.screenshot(path=str(SCREENSHOT_DIR / "03_preview_1366.png"))

            # FLOW B: 8-color GLB -> 3-step Multicor Wizard -> Multi-Plate Switcher -> Slice Mesa 1 & 2
            print("[E2E] Flow B: 8-color GLB -> Assistente Multicor -> Multi-Plate Switcher...")
            page.goto(PREVIEW_URL, wait_until="networkidle")
            wait_for_canvas_frame(page, 400)
            page.locator("aside section").nth(1).locator("div.cursor-pointer").first.click()
            page.keyboard.press("Delete")
            wait_for_canvas_frame(page, 200)

            file_input = page.locator('input[type="file"][accept*=".glb"]')
            file_input.set_input_files(str(fixtures["glb"]))
            page.wait_for_selector("text=Assistente Multicor", timeout=15000)
            wait_for_canvas_frame(page, 500)

            wizard_text = page.locator("main > aside").nth(1).inner_text()
            assert "mesas AD5X" in wizard_text, f"Expected multi-plate summary in wizard Step 2, got:\n{wizard_text}"
            assert_no_layout_overlaps(page, "glb-wizard-step2-1366x768")
            page.screenshot(path=str(SCREENSHOT_DIR / "04_glb_wizard_step2_1366.png"))

            # Verify zero overlap at 1280x720 WITH Assistente Multicor docked open + active tool!
            page.set_viewport_size({"width": 1280, "height": 720})
            wait_for_canvas_frame(page, 250)
            page.keyboard.press("t")
            wait_for_canvas_frame(page, 150)
            assert_no_layout_overlaps(page, "glb-wizard-step2-1280x720-move", check_tool="move")
            page.keyboard.press("n")
            wait_for_canvas_frame(page, 150)
            assert_no_layout_overlaps(page, "glb-wizard-step2-1280x720-paint", check_tool="paint")
            page.screenshot(path=str(SCREENSHOT_DIR / "05_glb_wizard_step2_1280.png"))
            page.keyboard.press("Escape")

            # Back to 1366x768: expand manual fine-tune, advance to Step 3, generate & slice Mesa 1
            page.set_viewport_size({"width": 1366, "height": 768})
            wait_for_canvas_frame(page, 200)
            page.get_by_text("Ajustar partes manualmente").click()
            wait_for_canvas_frame(page, 150)
            page.get_by_role("button", name="Próximo: Gerar e Fatiar").click()
            wait_for_canvas_frame(page, 200)
            page.screenshot(path=str(SCREENSHOT_DIR / "06_glb_wizard_step3_1366.png"))

            slice_m1_btn = page.get_by_role("button", name=re.compile(r"Gerar \d+ peças e Fatiar Mesa 1"))
            slice_m1_btn.click()
            page.wait_for_selector("text=Resumo do Fatiamento AD5X", timeout=20000)
            wait_for_canvas_frame(page, 400)
            preview_text = page.locator("main > aside").first.inner_text()
            assert "trocas" in preview_text.lower(), "Expected IFS swap metric in Mesa 1 preview"

            # Return to Preparar and verify Multi-Plate Switcher!
            page.locator("#tab-prepare").click()
            wait_for_canvas_frame(page, 350)
            assert page.locator('[data-plate-btn="all"]').count() == 1, "Missing Todas plate button"
            assert page.locator('[data-plate-btn="1"]').count() == 1, "Missing Mesa 1 plate button"
            assert page.locator('[data-plate-btn="2"]').count() == 1, "Missing Mesa 2 plate button"
            page.screenshot(path=str(SCREENSHOT_DIR / "07_multiplate_switcher_1366.png"))

            # Isolate Mesa 2 & slice
            page.locator('[data-plate-btn="2"]').click()
            wait_for_canvas_frame(page, 250)
            page.locator("#btn-slice-plate").click()
            page.wait_for_selector("text=Resumo do Fatiamento AD5X", timeout=20000)
            wait_for_canvas_frame(page, 300)

            # FLOW C: Colorless STL + User's Real Reference Photo -> Vertex Colors -> Auto-Segment
            print("[E2E] Flow C: Colorless STL + Reference Photo -> Vertex Colors...")
            page.goto(PREVIEW_URL, wait_until="networkidle")
            wait_for_canvas_frame(page, 400)
            page.locator("aside section").nth(1).locator("div.cursor-pointer").first.click()
            page.keyboard.press("Delete")
            wait_for_canvas_frame(page, 200)

            page.locator('input[type="file"][accept*=".glb"]').set_input_files(str(fixtures["stl"]))
            wait_for_canvas_frame(page, 400)
            page.locator("#btn-auto-segment").click()
            wait_for_canvas_frame(page, 250)
            page.locator('input[type="file"][accept*="image/png"]').set_input_files(str(REF_PHOTO_PATH))
            page.wait_for_selector("text=Aplicar foto e analisar", timeout=10000)
            page.get_by_role("button", name="Aplicar foto e analisar").click()
            wait_for_canvas_frame(page, 500)
            stl_wiz_text = page.locator("main > aside").nth(1).inner_text()
            assert "partes →" in stl_wiz_text, f"Reference photo did not advance to Step 2:\n{stl_wiz_text}"
            page.screenshot(path=str(SCREENSHOT_DIR / "08_stl_refphoto_step2_1366.png"))

            # FLOW D: OBJ & 3MF import + slice
            print("[E2E] Flow D: OBJ & 3MF import + slice...")
            page.goto(PREVIEW_URL, wait_until="networkidle")
            wait_for_canvas_frame(page, 350)
            page.locator('input[type="file"][accept*=".glb"]').set_input_files(str(fixtures["obj"]))
            wait_for_canvas_frame(page, 300)
            page.locator('input[type="file"][accept*=".glb"]').set_input_files(str(fixtures["3mf"]))
            wait_for_canvas_frame(page, 350)
            assert "objetos na mesa (3)" in (page.locator("aside").first.text_content() or "").lower(), "OBJ/3MF did not add objects"
            page.locator("#btn-slice-plate").click()
            page.wait_for_selector("text=Resumo do Fatiamento AD5X", timeout=15000)

            # FLOW E: Flush Matrix 4x4 Modal
            print("[E2E] Flow E: Flush Matrix 4x4 modal...")
            page.locator("#tab-prepare").click()
            wait_for_canvas_frame(page, 200)
            page.locator("#btn-open-flush-matrix").click()
            page.wait_for_selector("text=Matriz de Purga IFS 4×4", timeout=8000)
            page.get_by_role("button", name="Auto-Calcular por Cor").click()
            page.get_by_role("button", name=re.compile(r"Aplicar Eco Anti-Poop")).click()
            wait_for_canvas_frame(page, 200)
            page.screenshot(path=str(SCREENSHOT_DIR / "09_flush_modal_1366.png"))
            page.get_by_role("button", name="Concluir").or_(page.locator(".fixed button").first).first.click()
            wait_for_canvas_frame(page, 150)

            # FLOW F: Calibration Studio
            print("[E2E] Flow F: Calibration Studio...")
            page.locator("#tab-calibration").click()
            page.wait_for_selector("text=Suíte de Calibração Avançada", timeout=8000)
            for test_title in ["Pressure Advance (PA / K)", "Escada de Purga IFS (Anti-Poop)", "Torre de Temperatura"]:
                page.get_by_text(test_title, exact=False).first.click()
                wait_for_canvas_frame(page, 150)
            page.screenshot(path=str(SCREENSHOT_DIR / "10_calibration_1366.png"))
            page.get_by_role("button", name=re.compile(r"Gerar Geometria|Gerar e Fatiar")).first.click()
            page.wait_for_selector("text=Resumo do Fatiamento AD5X", timeout=15000)

            # FLOW G: Device & LAN Panel
            print("[E2E] Flow G: Device panel & firmware toggle...")
            page.locator("#tab-device").click()
            page.wait_for_selector("text=Conexão LAN — Flashforge AD5X", timeout=8000)
            page.locator("#btn-toggle-firmware-mode").click()
            wait_for_canvas_frame(page, 250)
            assert "Z-Mod + QuickSwap-5X" in page.locator("#btn-toggle-firmware-mode").inner_text()
            page.screenshot(path=str(SCREENSHOT_DIR / "11_device_1366.png"))

            # FLOW H: Agent AD5X Copilot Drawer & Mutual Exclusion at 1920x1080
            print("[E2E] Flow H: Agent drawer & mutual exclusion at 1920x1080...")
            page.set_viewport_size({"width": 1920, "height": 1080})
            page.locator("#tab-prepare").click()
            wait_for_canvas_frame(page, 300)
            page.locator("#btn-auto-segment").click()
            wait_for_canvas_frame(page, 200)
            assert page.get_by_text("Assistente Multicor").count() >= 1
            page.locator("#btn-toggle-agent").click()
            wait_for_canvas_frame(page, 250)
            assert page.get_by_text("Assistente Multicor").count() == 0, "Assistente Multicor did not close when Agent opened"
            assert page.get_by_text("Agente AD5X Open-Source").count() >= 1, "Agent drawer did not open"
            assert_no_layout_overlaps(page, "agent-open-1920x1080")
            page.get_by_role("button", name="Analisar meu fatiamento atual").click()
            wait_for_canvas_frame(page, 500)
            page.screenshot(path=str(SCREENSHOT_DIR / "12_agent_1920.png"))

            browser.close()

        if page_errors:
            raise AssertionError("Uncaught page errors:\n  - " + "\n  - ".join(page_errors))
        if console_errors:
            raise AssertionError("Console errors:\n  - " + "\n  - ".join(console_errors))
        if console_warnings:
            raise AssertionError("Console warnings:\n  - " + "\n  - ".join(console_warnings))

        print("[E2E] ALL 8 FLOWS + LAYOUT CHECKS PASSED! 0 errors, 0 warnings!")
        print(f"[E2E] Screenshots saved to {SCREENSHOT_DIR}")
        return 0
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()


if __name__ == "__main__":
    sys.exit(main())
