@echo off
chcp 65001 >nul
echo ============================================================================
echo  FF-AD5X BambOrca — Instalador do Motor de Segmentacao 3D IA (RTX 3060 12GB)
echo ============================================================================
echo.
python --version >nul 2>&1
if errorlevel 1 (
  echo [ERRO] Python 3.10 ou 3.11 nao encontrado! Instale em https://www.python.org/downloads/
  pause
  exit /b 1
)

if not exist ".venv" (
  echo [1/4] Criando ambiente virtual Python (.venv)...
  python -m venv .venv
)

call .venv\Scripts\activate.bat
echo [2/4] Instalando PyTorch com suporte CUDA 12.1 para sua RTX 3060 12GB...
pip install --upgrade pip
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu121

echo [3/4] Instalando servidor FastAPI, Trimesh (GLB/STL/OBJ/3MF) e Scikit-Learn...
pip install -r requirements.txt

echo.
echo [4/4] Deseja tambem baixar o repositorio Tencent Hunyuan3D-Part (P3-SAM)?
echo (O motor GPU Spectral CUDA ja funciona imediatamente sem baixar pesos extras!)
set /p INSTALL_P3SAM="Digite S para baixar Hunyuan3D-Part P3-SAM ou N para iniciar ja [S/N]: "
if /I "%INSTALL_P3SAM%"=="S" (
  if not exist "Hunyuan3D-Part" (
    git clone https://github.com/Tencent-Hunyuan/Hunyuan3D-Part.git
  )
  echo Baixando checkpoint p3sam.ckpt (~1.8GB) do HuggingFace...
  python -c "from huggingface_hub import hf_hub_download; import os; os.makedirs('Hunyuan3D-Part/P3-SAM/weights', exist_ok=True); hf_hub_download('tencent/Hunyuan3D-Part', 'p3sam.ckpt', local_dir='Hunyuan3D-Part/P3-SAM/weights')"
)

echo.
echo [5/5] Deseja tambem instalar Meta SAM2 (Segmentacao Multi-Vista 85-95%% na RTX 3060 12GB)?
set /p INSTALL_SAM2="Digite S para instalar SAM2 ou N para continuar [S/N]: "
if /I "%INSTALL_SAM2%"=="S" (
  pip install git+https://github.com/facebookresearch/sam2.git
)

echo.
echo ============================================================================
echo  PRONTO! Iniciando o Worker na sua RTX 3060 em http://127.0.0.1:8765
echo  Deixe esta janela aberta e clique em "Segmentar IA" no BambOrca!
echo ============================================================================
python server.py
pause
