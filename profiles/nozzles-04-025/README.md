# Fork Dedicado — Flashforge AD5X Bicos 0.40 mm & 0.25 mm

Branch dedicada (`feat/nozzles-04-025`) a partir do **FF-AD5X BambOrca Slicer** (`feat/ad5x-bamborca-desktop-slicer`), isolando perfis, travas de segurança, calibrações e presets JSON do **OrcaSlicer / Orca-Flashforge** exclusivamente para os bicos **0.25 mm** e **0.40 mm**.

- **Impressora:** Flashforge AD5X (CoreXY 220×220×220 mm)
- **Firmware atual da bancada:** Stock original (IFS 4 canais)
- **Mesa atual:** PEI Texturizada AD5X (original)
- **Ordem de calibração (bico 0.25 mm):** **1º PLA** (validar bico/nivelamento/Z-offset) → **2º PETG** (fluxo/PA/MVS/retração próprios)

## Como importar os perfis no OrcaSlicer / Orca-Flashforge

1. Abra o **OrcaSlicer** ou **Orca-Flashforge**.
2. Vá em **Arquivo → Importar → Importar Configurações...** (`File → Import → Import Configs...`).
3. Importe os JSONs da pasta desejada:
   - **0.25 mm — PLA (foco atual):**
     - `orca/0.25mm/filament/AD5X 0.25mm PLA Stock (Baseline).json`
     - `orca/0.25mm/process/0.12mm Padrao @FF AD5X 0.25mm PLA.json`
     - `orca/0.25mm/machine/FF-AD5X 0.25mm Stock (Calibracao).json` *(opcional se já usa sua `Flashforge AD5X 0.25 nozzle WiFi`)*
   - **0.25 mm — PETG (próxima etapa):**
     - `orca/0.25mm/filament/AD5X 0.25mm PETG Stock (Baseline).json`
     - `orca/0.25mm/process/0.12mm Padrao @FF AD5X 0.25mm PETG.json`
     - `orca/0.25mm/process/0.14mm Funcional @FF AD5X 0.25mm PETG.json`
     - `orca/0.25mm/process/0.10mm Detalhe @FF AD5X 0.25mm PETG.json`
   - **0.40 mm (referência / uso diário):**
     - `orca/0.40mm/filament/AD5X 0.40mm PLA Stock (Baseline).json`
     - `orca/0.40mm/filament/AD5X 0.40mm PETG Stock (Baseline).json`
     - `orca/0.40mm/process/0.20mm Padrao @FF AD5X 0.40mm PETG.json`
     - `orca/0.40mm/machine/FF-AD5X 0.40mm Stock (Baseline).json`

> **Compatibilidade direta com seus perfis WiFi:** Todos os JSONs de `0.25 mm` já incluem `"Flashforge AD5X 0.25 nozzle WiFi"` em `compatible_printers`, e todos os de `0.40 mm` incluem `"Flashforge AD5X 0.4 nozzle WIFI"`, além das grafias oficiais `FlashForge AD5X 0.25 nozzle` / `Flashforge AD5X 0.4 nozzle`.

## Pré-checklist antes do 1º teste (0.25 mm + PLA)

- [x] Bico 0.25 mm instalado e **autocalibragem da própria impressora** concluída
- [ ] Confirmar na tela touchscreen da AD5X que o **diâmetro do bico está selecionado como `0.25 mm`**
- [ ] Selecionar **Placa PEI Texturizada (`Textured PEI Plate`)** no Orca (mesmo se a imagem 3D mostrar *Smooth PEI Plate*)
- [ ] Trocar o canal IFS de `ABS+` para **`AD5X 0.25mm PLA Stock (Baseline)`** (não fatiar PLA com perfil de ABS+!)
- [ ] Confirmar PLA puro (sem fibra, madeira, mármore ou glitter)

## Perfil Calibrado — Bico 0.25 mm + PLA (1º — Concluído ✅)

| Parâmetro | PLA (0.25 mm) | Observação |
| --- | --- | --- |
| Z-offset | `0.090 mm` (tela AD5X) + `-0.02 mm` (Orca) | Validado em brim selado e 1ª camada uniforme |
| Altura de camada / 1ª camada | `0.12 mm` / `0.15 mm` | Faixa segura: `0.08–0.16 mm` |
| Largura de linha (padrão / ext.) | `0.25 mm` / `0.25 mm` | 1ª camada / interna / infill: `0.30 mm` |
| Temperatura do bico | `220 °C` (`225 °C` 1ª camada) | Validado na torre `225 → 205 °C` (delamina em `210 °C`) |
| Mesa (PEI Texturizada) | `60 °C` (`65 °C` 1ª camada) | Aderência firme na PEI sem pé de elefante |
| Flow Ratio | `0.94` | Calibrado em Pass 1 (`-5`) e Pass 2 (`-4`) |
| Max Volumetric Speed (MVS) | `6.5 mm³/s` | Testado sem falhas até `7.27 mm³/s` (~90% de margem) |
| Pressure Advance (PA) | `0.11` | Vencedor no PA Pattern (`0.04 → 0.16`, passo `0.01`) |
| Retração | `0.5 mm @ 45 mm/s` | Faixa `0.2–0.7 mm` limpa; Z-hop `0.3 mm` (`Auto Lift`) |
| Ventoinha (Fan) | `0%` (1ª camada) → `100%` | Resfriamento máximo a partir da camada 2 |
| Velocidades / Aceleração | 1ª camada `25 mm/s` • Ext. `60 mm/s` • Int. `120 mm/s` | `6000` normal / `3000` externa |

## Baseline Segura — Bico 0.25 mm + PETG (2º)

| Parâmetro | PETG (0.25 mm) | Observação |
| --- | --- | --- |
| Altura de camada / 1ª camada | `0.12 mm` / `0.15 mm` | Subir Z-offset `+0.02 a +0.04 mm` se grudar demais |
| Largura de linha (padrão / ext.) | `0.26 mm` / `0.25 mm` | Interna / 1ª camada / infill: `0.30 mm` |
| Temperatura do bico | `245 °C` (`250 °C` 1ª camada) | +5 °C vs 0.40 mm |
| Mesa (PEI Texturizada) | `75 °C` (`80 °C` se soltar) | Sem esmagar demais na PEI |
| Flow Ratio | `0.96` | Ponto de partida antes do Pass 1 & 2 |
| Max Volumetric Speed (MVS) | `4.5 mm³/s` | PETG comum em 0.25 mm costuma bater `3.5–6.5 mm³/s` |
| Pressure Advance (PA) | `0.10` | Calibrar via PA Pattern |
| Retração | `0.8 mm @ 40 mm/s` | Nunca passar de `1.4 mm` |
| Ventoinha (Fan) | `0%` (3 primeiras camadas) / `25–45%` normal / `75%` overhangs | Evita delaminação em camada fina |
| Velocidades / Aceleração | 1ª camada `25 mm/s` • Ext. `60 mm/s` • Int. `110 mm/s` | `5000` normal / `2500` externa |

### Cuidados na transição PLA → PETG no bico 0.25 mm
- Faça uma **purga generosa a `245–250 °C`** ao trocar de PLA para PETG para não carbonizar resíduo de PLA dentro do orifício fino.
- **Lave a PEI Texturizada** com água morna + detergente neutro entre PLA e PETG (resíduo de um prejudica a aderência do outro).

> **Alerta crítico do OrcaSlicer / Orca-Flashforge com bico 0.25 mm:**  
> Ao abrir os testes embutidos de calibração (`Flow`, `PA`, `Retração`, `Max Flowrate`), o Orca pode sobrescrever `layer_height` para `0.20 mm` (padrão de 0.4 mm). **Sempre confira antes de fatiar** e volte para `layer_height = 0.12 mm` e `1ª camada = 0.15 mm`.

## Roteiro de Calibração (6 Passos)

1. **Passo 1 — 1ª Camada & Z-Offset (PLA):** cubo `60 × 60 × 0.15 mm`, `layer_height = 0.12 mm`, **Leveling ligado antes da impressão**.
2. **Passo 2 — Torre de Temperatura:** PLA (`230 → 195 °C`) / PETG (`255 → 225 °C`), passo `5 °C`.
3. **Passo 3 — Taxa de Fluxo (`Pass 1: -20% a +20%` → `Pass 2: -9% a 0%`).**
4. **Passo 4 — Pressure Advance (`PA Pattern`):** PLA (`0.04 → 0.16`) / PETG (`0.04 → 0.18`), passo `0.01`.
5. **Passo 5 — Fluxo Volumétrico Máximo (`MVS`):** PLA (`2 → 12 mm³/s`) / PETG (`1.5 → 10 mm³/s`), aplicar **85–90%**.
6. **Passo 6 — Retração (`0.2 → 1.4 mm`, passo `0.1 mm`).**

Todos os resultados medidos são registrados em [`calibration-log.json`](./calibration-log.json) e promovidos para os JSONs e para `src/data/ad5xPresets.ts`.
