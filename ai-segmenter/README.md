# FF-AD5X BambOrca — Worker IA de Segmentação 3D (RTX 3060 12GB / Nuvem)

Este serviço open-source (FastAPI + PyTorch CUDA) roda **localmente na sua RTX 3060 12 GB** ou em **qualquer servidor GPU na nuvem** (RunPod, Hugging Face Spaces, Docker GPU) e se conecta direto ao **FF-AD5X BambOrca Slicer**.

## Recursos
- **Sem limite de 4 cores:** segmenta bonecos `.glb`, `.gltf`, `.obj`, `.stl` e `.3mf` em **2 a 16 partes/cores reais**.
- **Multi-Partes Multicores para AD5X:** agrupa automaticamente em **Mesas de até 4 cores IFS** (ex.: Cabeça 4 cores, Tronco 3 cores, Shorts+Botas 4 cores, Base 1 cor).
- **Backends suportados:**
  1. `hunyuan_p3sam` — Tencent **Hunyuan3D-Part (P3-SAM)** em FP16 (~7,5 GB VRAM).
  2. `partfield` — NVIDIA **PartField** em FP16 (~6 GB VRAM).
  3. `spectral_cuda` — **PyTorch CUDA Spectral Concavity + Cor GLB** (funciona imediatamente na RTX 3060 sem baixar checkpoints extras!).

## Como rodar localmente na RTX 3060 12 GB (Windows)
1. Dê duplo-clique em **`install_rtx3060.bat`** (na primeira vez).
2. Nas próximas vezes, use **`start_worker.bat`**.
3. No BambOrca, abra **Segmentar IA** na barra 3D — o endpoint padrão `http://127.0.0.1:8765` conecta automaticamente!

## Como rodar na Nuvem (Docker / RunPod / HuggingFace)
```bash
docker build -t bamborca-ai-segmenter .
docker run --gpus all -p 8765:8765 -e BAMBORCA_AI_API_KEY=sua_chave_secreta bamborca-ai-segmenter
```
Depois cole a URL HTTPS + chave na aba **Neural RTX 3060 / Nuvem** dentro do BambOrca!
