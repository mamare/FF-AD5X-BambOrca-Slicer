# FF-AD5X BambOrca Slicer

Aplicativo **desktop open-source (MIT)** no estilo **Bambu Studio / OrcaSlicer**, desenvolvido especificamente para a impressora 3D **Flashforge AD5X** (CoreXY 220×220×220 mm, hotend 300 °C, 600 mm/s, 20.000 mm/s², módulo **IFS de 4 cores**), com foco em **reduzir desperdício de purga ("poop")**, **maximizar performance** (Firmware Original Stock e Z-Mod/QuickSwap-5X) e oferecer um **Agente Copiloto & Monitor (Watchdog) Open-Source**.

## Principais Recursos

- **Aplicativo Desktop Real (Electron + React 19 + Three.js + Node.js)**
  - Janela nativa escura estilo CAD/Bambu Studio, sem depender de navegador e sem bloqueios CORS para falar com sua AD5X na rede local.
  - Empacotamento Windows `.exe` (instalador NSIS + executável portátil) via `electron-builder` e workflow automático no GitHub Actions (`.github/workflows/build-windows.yml`).
- **Suporte Nativo ao Sistema IFS (4 Canais Automáticos `T0–T3`)**
  - Rack visual de 4 canais com cor, material (`PLA`, `HS-PLA`, `PLA-Silk`, `PLA-CF`, `PETG`, `TPU-64D`, `ABS`, `ASA`), temperatura, fluxo, Pressure Advance e custo por kg em R$.
  - Validação automática de compatibilidade térmica entre canais IFS (evita erros de fatiamento no Stock) e alerta de overhang sem ventoinha auxiliar lateral.
  - **Pintura IFS por faixas de altura (Z)** e atribuição por objeto com visualização 3D direta na malha.
  - **Exportação `.gcode.3mf` nativo** (com `Metadata/slice_info.config` + miniatura PNG) para liberar o **mapeamento interativo dos 4 canais direto na tela da AD5X**.
- **Motor Anti-Desperdício (Anti-Poop) + Otimização de Firmware**
  - **Matriz de Purga 4×4 Perceptual** (auto-cálculo por contraste de cor Preto→Branco vs Branco→Preto) + Multiplicador Global.
  - Purga no preenchimento (*Flush into Infill*), Purga nos suportes, Torre de Purga configurável e Estacionamento Antecipado (*Early Nozzle Park* anti-bolha).
  - **Modo Duplo de Firmware**:
    - **Firmware Stock Original (Porta 8898/8899)**: pronto para usar hoje mesmo sem modificar sua AD5X.
    - **Z-Mod Klipper + QuickSwap-5X + KAMP (Porta 7125)**: habilita *Retract-Before-Cut* (reduz 45–60% do desperdício), trocas paralelas (66s → 38s), malha adaptativa KAMP e download de `ad5x_bamborca_macros.cfg`.
- **Suíte de Calibração Avançada (8 Módulos)**
  - Torre de Temperatura, Taxa de Fluxo (Pass 1 e Pass 2 + calculadora automática), Pressure Advance (K), Torre de Retração Direct-Drive, Fluxo Volumétrico Máximo (MVS), VFA & Tolerância CoreXY e **Escada de Purga IFS (exclusiva AD5X)**.
  - Cada teste gera a geometria 3D + G-code com varredura por camada e grava o resultado calibrado direto no canal IFS.
- **Agente Copiloto & Print Watchdog Open-Source**
  - Funciona **100% offline sem setup** com motor especialista AD5X (auditoria de fatiamento, otimização em 1 clique, diagnóstico de impressão e Watchdog térmico em tempo real).
  - Conecta-se nativamente a modelos open-source locais via **Ollama (`http://127.0.0.1:11434`)** ou **LM Studio / API OpenAI-Compatible**.

## Como Rodar e Gerar o `.exe` no Windows

Pré-requisito: [Bun](https://bun.sh) instalado no Windows.

```bash
# 1. Instalar dependências
bun install --frozen-lockfile

# 2. Abrir o aplicativo desktop em modo desenvolvimento
bun run dev:desktop

# 3. Gerar o instalador Windows (.exe NSIS + portátil) na pasta release/
bun run dist:win
```

Você também pode baixar o `.exe` compilado automaticamente pela aba **Actions → Build Windows Desktop Installer (.exe)** do GitHub.

## Licença

MIT Open-Source — veja [LICENSE](./LICENSE).
