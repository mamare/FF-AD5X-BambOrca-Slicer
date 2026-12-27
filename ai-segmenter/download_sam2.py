"""Downloads the Meta SAM 2.1 Hiera-Small checkpoint (~184 MB) for multi-view segmentation.

Tries HuggingFace Hub first (`facebook/sam2.1-hiera-small`), then falls back to Meta's
official public download URL without crashing the installer on transient network errors.
"""

from __future__ import annotations

import urllib.request
from pathlib import Path

REPO_ID = "facebook/sam2.1-hiera-small"
FILENAME = "sam2.1_hiera_small.pt"
DIRECT_URL = "https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt"


def main() -> int:
    target_dir = Path(__file__).parent / "sam2_weights"
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / FILENAME

    if target_path.exists() and target_path.stat().st_size > 10 * 1024 * 1024:
        print(f"[OK] Checkpoint SAM2.1 ja existe em: {target_path}")
        return 0

    try:
        from huggingface_hub import hf_hub_download

        print(f"Baixando {REPO_ID}/{FILENAME} via HuggingFace...")
        local_path = hf_hub_download(
            repo_id=REPO_ID,
            filename=FILENAME,
            local_dir=str(target_dir),
        )
        print(f"[OK] Checkpoint SAM2.1 salvo em: {local_path}")
        return 0
    except Exception as exc:
        print(f"[INFO] HuggingFace indisponivel ({exc}). Tentando URL oficial da Meta...")

    try:
        urllib.request.urlretrieve(DIRECT_URL, str(target_path))
        print(f"[OK] Checkpoint SAM2.1 salvo em: {target_path}")
        return 0
    except Exception as exc:
        print(
            f"[AVISO] Nao foi possivel baixar {FILENAME} automaticamente ({exc}). "
            "O worker seguira funcionando com Spectral CUDA CIE-Lab."
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
