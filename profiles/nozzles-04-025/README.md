# Fork Dedicado — Flashforge AD5X Bicos 0.40 mm & 0.25 mm

Branch dedicada (`feat/nozzles-04-025`) a partir do **FF-AD5X BambOrca Slicer** (`feat/ad5x-bamborca-desktop-slicer`), isolando perfis, travas de segurança, calibrações e presets JSON do **OrcaSlicer / Orca-Flashforge** exclusivamente para os bicos **0.25 mm** e **0.40 mm**.

- **Impressora:** Flashforge AD5X (CoreXY 220×220×220 mm)
- **Firmware atual da bancada:** Stock original (IFS 4 canais)
- **Mesa atual:** PEI Texturizada AD5X (original)
- **Foco atual:** **Bico 0.25 mm + PETG** (autocalibração da própria impressora já concluída)

## Como importar os perfis no OrcaSlicer / Orca-Flashforge

1. Abra o **OrcaSlicer** ou **Orca-Flashforge**.
2. Vá em **Arquivo → Importar → Importar Configurações...** (`File → Import → Import Configs...`).
3. Importe os JSONs da pasta desejada:
   - **0.25 mm (foco atual):**
     - `orca/0.25mm/machine/FF-AD5X 0.25mm Stock (Calibracao).json`
     - `orca/0.25mm/process/0.12mm Padrao @FF AD5X 0.25mm PETG.json`
     - `orca/0.25mm/process/0.14mm Funcional @FF AD5X 0.25mm PETG.json`
     - `orca/0.25mm/process/0.10mm Detalhe @FF AD5X 0.25mm PETG.json`
     - `orca/0.25mm/filament/AD5X 0.25mm PETG Stock (Baseline).json`
   - **0.40 mm (referência / uso diário):**
     - `orca/0.40mm/machine/FF-AD5X 0.40mm Stock (Baseline).json`
     - `orca/0.40mm/process/0.20mm Padrao @FF AD5X 0.40mm PETG.json`
     - `orca/0.40mm/filament/AD5X 0.40mm PETG Stock (Baseline).json`

> **Nota sobre compatibilidade de nomes no upstream:** No Orca-Flashforge oficial, o perfil 0.25 mm usa `FlashForge AD5X 0.25 nozzle` (`F` maiúsculo) enquanto o 0.4 mm usa `Flashforge AD5X 0.4 nozzle` (`f` minúsculo). Os JSONs desta pasta já incluem ambas as grafias em `compatible_printers`.

## Pré-checklist antes do 1º teste (0.25 mm + PETG)

- [x] Bico 0.25 mm instalado e **autocalibragem da própria impressora** concluída
- [ ] Confirmar na tela touchscreen da AD5X que o **diâmetro do bico está selecionado como `0.25 mm`**
- [ ] Confirmar que o **PETG está seco** (umidade gera bolhas, estalos e teias no bico fino) e **sem fibra/partículas** (nada de CF, GF, madeira ou mármore)
- [ ] Lavar a **PEI Texturizada** com água morna + detergente neutro (não usar só álcool se houver gordura)
- [ ] Evitar esmagar demais a 1ª camada (PETG adere forte na PEI)

## Baseline Segura — Bico 0.25 mm + PETG (AD5X Stock)

| Parâmetro | Valor inicial | Observação |
| --- | --- | --- |
| Altura de camada (`layer_height`) | `0.12 mm` | Faixa segura: `0.08–0.16 mm` |
| 1ª camada (`initial_layer_print_height`) | `0.15 mm` | Dá folga para compensar a textura da PEI |
| Largura de linha (padrão / externa) | `0.26 mm` / `0.25 mm` | Interna / 1ª camada / preenchimento: `0.30 mm` |
| Temperatura do bico | `245 °C` (`250 °C` 1ª camada) | 0.25 mm costuma pedir +5 °C vs 0.40 mm |
| Mesa (PEI Texturizada) | `75 °C` (ou `80 °C` se soltar) | Sem cola para uso leve; fina camada de cola se grudar demais |
| Flow Ratio | `0.96` | Ponto de partida antes do Pass 1 & 2 |
| Max Volumetric Speed (MVS) | `4.5 mm³/s` | PETG comum em 0.25 mm geralmente bate `3.5–6.5 mm³/s` |
| Pressure Advance (PA) | `0.10` | Muito maior que 0.40 mm pela resistência hidráulica `∝ 1/r⁴` |
| Retração | `0.8 mm @ 40 mm/s` | Nunca passar de `1.4 mm` no 0.25 mm (risco de entupimento) |
| Ventoinha (Fan) | `0%` (3 primeiras camadas) / `25–45%` normal / `75%` overhangs | AD5X não tem fan auxiliar lateral |
| Velocidades | 1ª camada `25 mm/s` • Externa `60 mm/s` • Interna `110 mm/s` • Infill `100 mm/s` | Aceleração: `5000` normal / `2500` externa |

> **Alerta crítico do OrcaSlicer / Orca-Flashforge com bico 0.25 mm:**  
> Ao abrir os testes embutidos de calibração (`Flow`, `PA`, `Retração`, `Max Flowrate`), o Orca pode sobrescrever `layer_height` para `0.20 mm` (padrão de 0.4 mm). **Sempre confira antes de fatiar** e volte para `layer_height = 0.12 mm` e `1ª camada = 0.15 mm`.

## Roteiro de Calibração (6 Passos)

1. **Passo 1 — 1ª Camada & Z-Offset**
   - Adicione um cubo primitivo redimensionado para **60 × 60 × 0.15 mm** no Orca, `layer_height = 0.12 mm`, `initial_layer_print_height = 0.15 mm`, **Leveling ligado antes da impressão**.
   - Avalie: linhas fundidas sem frestas (alto demais) e sem sulcos/aspereza/bico raspando (baixo demais).
2. **Passo 2 — Torre de Temperatura (`255 → 225 °C`, passo `5 °C`)**
   - Escolha a faixa com melhor equilíbrio entre brilho, ponte limpa, ausência de teias e resistência entre camadas.
3. **Passo 3 — Taxa de Fluxo (`Flow Pass 1: -20% a +20%` → `Pass 2: -9% a 0%`)**
   - Fórmula: `NovoFlow = FlowAtual × (100 + Modificador) / 100`.
   - Confira `layer_height = 0.12 mm` nos dois passes!
4. **Passo 4 — Pressure Advance (`PA Pattern: 0.04 → 0.18`, passo `0.01`)**
   - Use **PA Pattern** (muito mais confiável que PA Line na PEI texturizada).
   - Observe o vértice de 90° mais nítido sem bolha nem falha antes do canto.
5. **Passo 5 — Fluxo Volumétrico Máximo (`MVS: 1.5 → 10 mm³/s`, passo `0.5`)**
   - Anote onde começa mudança de brilho (brilhante → fosco), sub-extrusão ou clique na extrusora.
   - Aplique **85–90%** do valor medido.
6. **Passo 6 — Retração (`0.2 → 1.4 mm`, passo `0.1 mm`)**
   - Escolha o **menor comprimento** sem stringing. Evite passar de `1.4 mm`.

Todos os resultados medidos são registrados em [`calibration-log.json`](./calibration-log.json) e promovidos para os JSONs e para `src/data/ad5xPresets.ts`.
