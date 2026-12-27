"""Downloads the Tencent Hunyuan3D-Part P3-SAM checkpoint from HuggingFace.

Tries the current safetensors path first (`p3sam/p3sam.safetensors`), then falls back
to older layout names so installation stays resilient without raw tracebacks.
"""

from __future__ import annotations

import os
from pathlib import Path

from huggingface_hub import hf_hub_download

REPO_ID = "tencent/Hunyuan3D-Part"
CANDIDATES = (
    "p3sam/p3sam.safetensors",
    "p3sam.safetensors",
    "p3sam.pt",
    "p3sam.ckpt",
)


def main() -> int:
    target_dir = Path(os.environ.get("HUNYUAN_PART_DIR", Path(__file__).parent / "Hunyuan3D-Part")) / "P3-SAM" / "weights"
    target_dir.mkdir(parents=True, exist_ok=True)

    for rel in CANDIDATES:
        existing = target_dir / rel
        if existing.exists():
            print(f"[OK] Checkpoint P3-SAM ja existe em: {existing}")
            return 0

    for rel in CANDIDATES:
        try:
            print(f"Tentando baixar {REPO_ID}/{rel} ...")
            local_path = hf_hub_download(
                repo_id=REPO_ID,
                filename=rel,
                local_dir=str(target_dir),
            )
            print(f"[OK] Checkpoint P3-SAM salvo em: {local_path}")
            return 0
        except Exception as exc:
            print(f"[INFO] {rel} indisponivel ({exc}).")

    print(
        "[AVISO] Nenhum checkpoint P3-SAM encontrado automaticamente no HuggingFace. "
        "O worker seguira funcionando com Spectral CUDA + SAM2."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
