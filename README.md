# Voice Dataset Studio

Estúdio web estático e privado para gravar datasets de voz em **WAV 48 kHz 16-bit PCM Mono cru** direto no navegador (PC ou celular), pronto para treinar modelos **LoRA** como **VoxCPM2 (48 kHz)**, **Qwen3-TTS 1.7B** ou enviar como stems de estúdio.

## Recursos

- **Captura de Estúdio Real:** grava via Web Audio API (`AudioWorklet`) com `echoCancellation`, `noiseSuppression` e `autoGainControl` desativados (sem distorção de chamada telefônica) e saída garantida em **48 kHz · 16-bit PCM · Mono**.
- **Medidor dBFS Calibrado + Checagem de Ruído (3s):** mostra a zona ideal (`-18 dB` a `-6 dB`), alerta de clipagem (`CLIP`) e mede o ruído de fundo do ambiente antes de começar.
- **100% Privado no Navegador:** nenhum áudio sai do seu dispositivo — tudo fica salvo localmente em `IndexedDB` para continuar de onde parou.
- **Multi-Projetos Reutilizável:** já vem carregado com o **Kit Mestre PT-BR (180 falas · ~30 min · 7 módulos multi-canal + 5 Âncoras Ouro)** e permite criar/importar quantos novos roteiros (`.txt` ou `.json`) quiser para outros canais ou personagens.
- **Exportação ZIP Pronta para Treino:** empacota instantaneamente em um `.zip` sem perda:
  - `wavs/001.wav` … `wavs/180.wav`
  - `ref_anchors/*.wav` (cópias automáticas das falas âncora)
  - `metadata.jsonl` (pareamento 1:1 `audio` + `text` + métricas)
  - `manifest.json` (resumo técnico do microfone, duração total e alertas)

## Atalhos de Teclado

- `Espaço` — Iniciar / Parar gravação
- `P` — Ouvir o take gravado
- `R` — Apagar e regravar a fala atual
- `←` / `→` ou `Enter` — Voltar / Avançar fala
