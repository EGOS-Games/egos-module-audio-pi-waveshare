# EGOS Module AV — Architecture

Audio-only software mixer for Raspberry Pi Zero 2W + Waveshare WM8960 HAT.

## Data flow

```
                MQTT in
                   │
                   ▼
           ┌───────────────┐
           │  MQTTHandler  │  translates EGOS audio commands
           └───────┬───────┘
                   │
                   ▼
           ┌───────────────┐
           │     Mixer     │  11 track slots, mix loop @ ~23 ms
           └───────┬───────┘
                   │
          per-tick readFrames()
                   │
       ┌───────────┴───────────┐
       ▼                       ▼
 SampleSource            StreamSource
 (in-memory PCM)         (fs.createReadStream → RingBuffer)
       │                       │
       └───────────┬───────────┘
                   │
         volume + balance gain
                   │
                   ▼
         Int32Array accumulator
                   │
                   ▼
             Peak Limiter
                   │
                   ▼
              Int16 buffer
                   │
                   ▼
             aplay stdin
                   │
                   ▼
          ALSA "default" device
                   │
                   ▼
           dmix (asound.conf)
                   │
                   ▼
          WM8960 HAT → speakers
```

## File responsibilities

| File | Role |
|---|---|
| `module-audio.js` | Entrypoint; wires everything and handles shutdown signals. |
| `src/config.js` | Env-var config with defaults. |
| `src/constants.js` | Audio format constants. |
| `src/mixer.js` | Owns aplay, runs the mix loop, manages track slots. |
| `src/track.js` | Abstract Track base class. |
| `src/sample-source.js` | In-memory PCM playback (low latency). |
| `src/stream-source.js` | Disk-streamed WAV via ring buffer. |
| `src/ring-buffer.js` | Fixed-capacity circular byte buffer. |
| `src/wav-decoder.js` | Parses 16-bit PCM WAV headers. |
| `src/sample-loader.js` | Loads preloaded WAVs from `data/audio/` at startup. |
| `src/url-resolver.js` | Downloads and caches http(s) WAV URLs with device-token signing. |
| `src/mqtt-handler.js` | EGOS command schema ↔ mixer translation. |
| `src/limiter.js` | Master-bus peak limiter. |

## Format contract

- **Sample rate:** 44100 Hz
- **Channels:** 2 (stereo)
- **Bit depth:** 16-bit signed little-endian (S16_LE)
- **Frame size:** 4 bytes
- **Buffer:** 1024 frames per mix cycle (~23.2 ms)
- **Input format:** WAV only. The cloud game-sync code is expected to pre-convert all assets to this format.

## Known limits

- **11 track slots** — matches EGOS `trackId 0..10`
- **~20 MB per preloaded sample** (configurable via `MAX_SAMPLE_SIZE_BYTES`)
- **Single output device globally.** `setOutput` swaps between `default` (Waveshare) and `plughw:2,0` (HDMI) by respawning `aplay`. There is no per-track routing.
- **Mix loop runs on the event loop.** Heavy blocking code anywhere in the process will cause audio glitches.

## Environment variables

| Var | Default | Meaning |
|---|---|---|
| `CLIENT_ID` | derived from wlan0/eth0 MAC as `audio-<last6hex>`, or `audio-0000` on dev | MQTT client id |
| `ALSA_DEVICE` | `default` | ALSA device for aplay |
| `MAX_TRACKS` | `11` | Number of track slots |
| `SAMPLES_DIR` | `<module>/data/audio` | Preloaded WAV scan root |
| `BUFFER_FRAMES` | `1024` | Frames per mix cycle |
| `MAX_SAMPLE_SIZE_BYTES` | `20971520` | Warn/skip threshold for preloaded samples |
| `LOG_LEVEL` | `info` | Logger level |

## Troubleshooting

| Symptom | Check |
|---|---|
| `aplay: command not found` | `sudo apt install alsa-utils` |
| No audio from speaker | `aplay -l` must list `wm8960soundcard`; `/etc/asound.conf` must match `configuration/asound.conf` |
| MCLK error in aplay stderr | Confirm dmix config in `/etc/asound.conf` — the WM8960 needs dmix to bypass missing MCLK on Pi Zero 2W |
| Distortion | Reduce per-track volumes or master volume. The limiter is a safety net, not a loudness maximizer. |
| HDMI path broken | HDMI uses `plughw:2,0`. Check `aplay -l` for the actual HDMI card number; adjust `HDMI_DEVICE` in `src/mqtt-handler.js` if needed. |
| `ENOENT` on startup for samples dir | Create `data/audio/` or set `SAMPLES_DIR` to an existing dir |
| Choppy audio under load | A 4–6 simultaneous-stream ceiling is realistic on a Pi Zero 2W. Prefer preloaded samples (in-memory) over streamed URLs for SFX. |
