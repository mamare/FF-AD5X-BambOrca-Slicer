@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================================
echo  FF-AD5X BambOrca - Instalador do Motor de Segmentacao 3D IA (RTX 3060 12GB)
echo ============================================================================
echo.

:FIND_PYTHON
set "PY_CMD="
python --version >nul 2>&1
if not errorlevel 1 set "PY_CMD=python"
if not defined PY_CMD py -3 --version >nul 2>&1
if not defined PY_CMD if not errorlevel 1 set "PY_CMD=py -3"
if not defined PY_CMD goto :NO_PYTHON

:CHECK_VENV
if exist ".venv\Scripts\python.exe" goto :INSTALL_DEPS
echo [1/5] Criando ambiente virtual Python em .venv ...
%PY_CMD% -m venv ".venv"
if errorlevel 1 goto :FAIL

:INSTALL_DEPS
echo [2/5] Atualizando pip e instalando PyTorch CUDA 12.1 para RTX 3060 12GB...
".venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 goto :FAIL
".venv\Scripts\python.exe" -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu121
if errorlevel 1 goto :FAIL

echo [3/5] Instalando servidor FastAPI, Trimesh e Scikit-Learn...
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :FAIL

:ASK_P3SAM
echo.
echo [4/5] Deseja baixar o repositorio Tencent Hunyuan3D-Part P3-SAM (~1.8GB)?
echo O motor GPU Spectral CUDA ja funciona imediatamente sem baixar pesos extras!
set "INSTALL_P3SAM=N"
set /p INSTALL_P3SAM="Digite S para baixar Hunyuan3D-Part P3-SAM ou N para pular [S/N]: "
if /I not "%INSTALL_P3SAM%"=="S" goto :ASK_SAM2
git --version >nul 2>&1
if errorlevel 1 echo [AVISO] Git nao encontrado - pulando Hunyuan3D-Part P3-SAM.
if errorlevel 1 goto :ASK_SAM2
if not exist "Hunyuan3D-Part" git clone https://github.com/Tencent-Hunyuan/Hunyuan3D-Part.git
echo Baixando checkpoint p3sam.ckpt do HuggingFace...
".venv\Scripts\python.exe" -c "from huggingface_hub import hf_hub_download; import os; os.makedirs('Hunyuan3D-Part/P3-SAM/weights', exist_ok=True); hf_hub_download('tencent/Hunyuan3D-Part', 'p3sam.ckpt', local_dir='Hunyuan3D-Part/P3-SAM/weights')"

:ASK_SAM2
echo.
echo [5/5] Deseja instalar Meta SAM2 para segmentacao multi-vista na RTX 3060 12GB?
set "INSTALL_SAM2=N"
set /p INSTALL_SAM2="Digite S para instalar SAM2 ou N para continuar [S/N]: "
if /I not "%INSTALL_SAM2%"=="S" goto :START_SERVER
git --version >nul 2>&1
if errorlevel 1 echo [AVISO] Git nao encontrado - pulando Meta SAM2.
if errorlevel 1 goto :START_SERVER
".venv\Scripts\python.exe" -m pip install git+https://github.com/facebookresearch/sam2.git

:START_SERVER
echo.
echo ============================================================================
echo  PRONTO! Iniciando o Worker na RTX 3060 em http://127.0.0.1:8765
echo  Deixe esta janela aberta e clique em Testar / Segmentar IA no BambOrca!
echo ============================================================================
".venv\Scripts\python.exe" server.py
pause
exit /b 0

:NO_PYTHON
echo [ERRO] Python 3.10 ou 3.11 nao encontrado!
echo Instale em https://www.python.org/downloads/ marcando "Add Python to PATH".
pause
exit /b 1

:FAIL
echo.
echo [ERRO] Falha durante a instalacao das dependencias Python.
echo Verifique sua conexao com a internet e permissoes nesta pasta.
pause
exit /b 1
