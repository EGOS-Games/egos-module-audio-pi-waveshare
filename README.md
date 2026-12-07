# EGOS Module Audio

Audio playback module for the EGOS platform. Runs on a Raspberry Pi Zero 2W with a Waveshare WM8960 audio HAT, exposes an MQTT command interface, and mixes up to 11 simultaneous WAV tracks through a software mixer into ALSA.

For the architectural deep-dive — data flow, file responsibilities, format contract, env vars, troubleshooting — see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). This README is the short version.

## What it does

The module sits on the EGOS MQTT bus as a single device (`audio1`, type `audio`) and listens for playback commands from the game engine. On each command it allocates one of 11 track slots, plays a WAV from either an in-memory preloaded sample or a streamed URL, and mixes all active tracks into a single stereo stream sent to `aplay`.

```
MQTT command ─▶ MQTTHandler ─▶ Mixer (11 slots) ─▶ aplay ─▶ ALSA (dmix) ─▶ WM8960 HAT
                                   ▲
                                   │
                       SampleSource / StreamSource
```

## How it runs

1. `module-audio.js` is the entrypoint. On startup it:
   - Reads config from env vars (see `src/config.js`).
   - Preloads every `.wav` under `data/audio/` into memory via `sample-loader.js`.
   - Creates a `UrlResolver` that downloads remote WAVs to a temp cache, signed with a device token received over MQTT.
   - Spawns `aplay` via the `Mixer` and starts the mix loop (1024 frames ≈ 23 ms per tick at 44.1 kHz stereo S16_LE).
   - Registers with the EGOS MQTT broker as client `audio-<mac-suffix>` and wires up the `MQTTHandler`.
2. The mix loop pulls PCM from every active track, applies per-track volume/balance, sums into an Int32 accumulator, runs a peak limiter, truncates to Int16, and writes to `aplay`'s stdin.
3. A heartbeat publishes mixer state every second so the cloud/studio UI can reflect which tracks are playing.

## MQTT command surface

Commands arrive on `{clientId}/device/audio1/output` with shape `{ command, parameters }`. Supported commands:

| Command | Parameters | Effect |
|---|---|---|
| `play` | `url`, `trackId?`, `volume?` (0–100), `balance?` (0–1), `loop?`, `outputDevice?` (0 \| 1) | Start a track. If `url` matches a preloaded sample name it plays from memory, otherwise it's streamed from disk after download. `trackId` omitted → first free slot. An `outputDevice` switches the device's output first, as `setOutput` does; an empty or unreadable one leaves the output alone. |
| `stop` / `remove` | `trackId?` | Stop one slot, or all slots if omitted. |
| `pause` / `resume` | `trackId?` | Pause/resume one slot or all. |
| `volume` | `volume` (0–100), `trackId?` | Per-track volume, or master volume if `trackId` omitted. |
| `loop` | `trackId`, `loop` (bool) | Toggle loop on an active track. |
| `setOutput` | `outputDevice`: `0` (Speaker) or `1` (HDMI); `'speaker'`/`'hdmi'` still accepted (any case, trimmed) | Swap the ALSA output globally by respawning `aplay` (0 → `default`, 1 → `plughw:2,0`). Missing or unreadable leaves the output as it is. The output is one per device; `trackId` is ignored (egos-cloud#1612). |

State is published on `{clientId}/device/audio1/state` and includes `playing`, `paused`, master `volume`, `outputDevice` (0 Speaker, 1 HDMI; the device's one output), and the list of active tracks.

## Preloaded samples vs streamed URLs

- **Preloaded** (`data/audio/**/*.wav`): decoded into PCM at startup, zero-latency playback, capped at ~20 MB per file. Use for SFX.
- **Streamed**: downloaded by `UrlResolver` to a temp cache, then read via `fs.createReadStream` into a ring buffer. Use for long-form music/ambience that shouldn't sit in RAM.

A `play` command is routed to the preloaded path when the URL's path ends with `<sample-key>.wav` — so the cloud can send a normal http URL and it'll still hit the in-memory cache if the file was preloaded.

## Hardware / OS setup

The Pi image needs:
- `alsa-utils` installed (`aplay` is the playback target).
- `/etc/asound.conf` set up with the dmix config in [`configuration/asound.conf`](configuration/asound.conf) — the WM8960 HAT needs dmix to bypass the missing MCLK on Pi Zero 2W.
- Waveshare HAT driver installed per [`configuration/Waveshare-HAT-Audio-Setup.md`](configuration/Waveshare-HAT-Audio-Setup.md).

See [`docs/PI-INTEGRATION-TEST.md`](docs/PI-INTEGRATION-TEST.md) for the end-to-end hardware validation checklist.

## Running locally

```bash
npm install
npm start          # runs module-audio.js against ALSA "default"
npm test           # jest unit tests in src/__tests__
```

Dev machines without the WM8960 can still run the process — `aplay` just plays through whatever `ALSA_DEVICE` resolves to. Set `LOG_LEVEL=debug` for verbose mixer output.

## Format contract

Everything on the bus is expected to already be 44.1 kHz / 16-bit / stereo WAV. The module does **not** resample or transcode; the cloud game-sync layer is responsible for pre-converting assets. Non-conforming files will be rejected at load time or produce garbage PCM when streamed.

## Key limits

- 11 track slots (matches EGOS `trackId 0..10`).
- Single global output device (no per-track routing).
- Realistic ceiling of 4–6 simultaneous streamed tracks on a Pi Zero 2W — prefer preloaded samples for anything latency-sensitive.
- Mix loop runs on the Node event loop; any blocking code in the process will glitch audio.
