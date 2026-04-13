# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

This is **EGOS-Module-Audio**, one hardware module in the larger EGOS monorepo. Parent-repo instructions live at `../../CLAUDE.md` and still apply (4-space indent, no dynamic imports, no architectural changes without approval, etc.).

## Commands

```bash
npm install
npm start              # node module-audio.js — runs against ALSA "default"
npm test               # jest unit tests under src/__tests__
npm run test:watch
npx jest src/__tests__/mixer.test.js            # single file
npx jest -t "mixes two tracks"                   # single test by name
```

Node >=20 required. `egos-module-sdk` is a local file dep at `../egos-module-sdk` — it must exist and be installed for `npm install` to succeed.

Dev machines without the WM8960 HAT can still run `npm start`; `aplay` falls back to whatever `ALSA_DEVICE` resolves to. Set `LOG_LEVEL=debug` for verbose mixer output.

## Architecture

Entry point `module-audio.js` wires five collaborators and lets the MQTT layer drive everything:

```
MQTT cmd → MQTTHandler → Mixer (11 slots) → aplay stdin → ALSA (dmix) → WM8960 HAT
                            ▲
                  SampleSource │ StreamSource
                  (preloaded)  │ (UrlResolver → temp cache → RingBuffer)
```

Key invariants a change in one file easily breaks:

- **Format contract is hard-coded to 44.1 kHz / 16-bit / stereo WAV.** No resampling anywhere. `wav-decoder.js`, `sample-loader.js`, `stream-source.js`, and `mixer.js` all assume this. The cloud pre-converts assets; non-conforming files are rejected at load or produce garbage PCM.
- **Mix loop runs on the Node event loop.** `Mixer` ticks every ~23 ms (1024 frames), pulls PCM from each active `Track`, sums into Int32, runs the peak `limiter`, truncates to Int16, writes to `aplay.stdin`. Any blocking work in the process glitches audio — avoid sync I/O, heavy JSON, etc. in hot paths.
- **11 track slots, fixed.** Matches EGOS `trackId 0..10`. `MAX_TRACKS` env exists but cloud/studio assumes 11.
- **Preloaded vs streamed routing** happens in `MQTTHandler`: a `play` URL whose path ends in `<sample-key>.wav` hits the in-memory `SampleSource`; anything else goes through `UrlResolver` → temp cache → `StreamSource` + `RingBuffer`. Cloud can always send an http URL; preloading is transparent.
- **`setOutput` respawns `aplay`** (speaker → `default`, hdmi → `plughw:2,0`). Output device is global — there is no per-track routing.
- **`clientId` derives from the wlan0/eth0 MAC** (`audio-<last6hex>`), falling back to `audio-0000` on dev machines. `CLIENT_ID` env overrides. Changing this format will break controller-side device registration.

MQTT surface (bus shape is `{clientId}/device/audio1/{output,state}`, device is always `audio1` type `audio`): see README.md for the full command table. `state` heartbeats every 1s with `playing`, `paused`, master `volume`, and active tracks.

## Things not to touch without discussion

- The mixer tick size / sample format constants in `src/constants.js` — downstream code assumes them.
- `configuration/asound.conf` and the Waveshare HAT setup — the dmix config is load-bearing for the Pi Zero 2W (missing MCLK).
- The `egos-module-sdk` dependency path — it's a file dep to the sibling package in this monorepo, not an npm package.
- **Do not run or build the EGOS Controller** (parent rule) — it deploys to a separate RPi.

## Reference docs

- `docs/ARCHITECTURE.md` — full data flow, file responsibilities, env vars, troubleshooting.
- `docs/PI-INTEGRATION-TEST.md` — end-to-end hardware validation checklist.
- `configuration/Waveshare-HAT-Audio-Setup.md` — HAT driver install steps.
- `README.md` — MQTT command table and key limits.
