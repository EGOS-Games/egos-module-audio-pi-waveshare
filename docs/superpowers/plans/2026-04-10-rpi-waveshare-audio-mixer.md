# Pi Zero 2W Waveshare Audio Mixer Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers-extended-cc:subagent-driven-development (if subagents available) or superpowers-extended-cc:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rewrite `EGOS-Module-AV` as an audio-only, in-process software mixer running on a Raspberry Pi Zero 2W with a Waveshare WM8960 HAT, driven by the existing EGOS MQTT command schema for the `audio` device type.

**Architecture:** A single `aplay` child process holds a continuous PCM output stream to ALSA (`default` device → existing dmix `asound.conf`). A mix loop fires every ~23 ms (1024 frames @ 44100 Hz stereo 16-bit), reads PCM from up to 11 track slots, applies per-track float volume, sums them into an int32 accumulator, runs a peak limiter on the master bus, clamps to int16, and writes the result to `aplay` stdin. Each track is either a **pre-loaded WAV** (raw PCM buffer in memory, read via an offset counter) or a **disk-streamed WAV** (raw PCM read in chunks via `fs.createReadStream`, buffered in a per-track ring buffer). The EGOS `MQTTClient` from `egos-module-sdk` is the only I/O boundary — no HTTP API. **WAV-only** (S16_LE, 44100 Hz, stereo, or coerced to it on load); the cloud game-sync code will pre-convert all assets.

**Tech Stack:**
- Node.js ≥ 20 (already the module's engine)
- `egos-module-sdk` (MQTT client, logger) — unchanged
- `uuid` (stream ids) — unchanged
- Node stdlib: `child_process.spawn` (aplay only), `fs`, `stream`, `events`, `path`, `crypto`
- `aplay` (from `alsa-utils`) as the single output sink
- **No ffmpeg. No Express. No new npm deps.**

---

## Background Context (read before starting)

### What exists today (`main` branch)

- `module-av.js` — AVModule class wiring `MQTTClient` → audio/video/touchscreen components. Registers devices `video1`, `audio1`. The audio command handler is ~250 lines of ffmpeg-stream bookkeeping.
- `components/output/audio.js` — `USBAudioPlayer extends EventEmitter`. Spawns one `ffmpeg` per track, routes to `default` (Waveshare) or `hw:2` (HDMI). Pause/resume via SIGSTOP/SIGCONT. Per-track volume is **broken** — `setVolume` shells out to `amixer` globally. Looping is duplicated across HDMI and Waveshare branches. URL download + MD5 cache baked in.
- `components/output/video.js`, `touchscreen.js` — to be **deleted** (audio-only refactor).
- `configuration/asound.conf` — known-good dmix config targeting card 1 (`wm8960soundcard`). Bypasses MCLK issue. **Keep as-is.**
- `configuration/Waveshare-HAT-Audio-Setup.md` — setup docs. **Keep as-is.**
- Last commit note on `main`: *"sound not working on speaker output, only HDMI"* — that bug becomes irrelevant in the rewrite (single output path).

### EGOS command schema we must honor (from egos-cloud device definitions)

```js
'audio': {
  commands: {
    play:    { url, loop?, volume?, balance?, outputDevice?, trackId? },
    remove:  { trackId },
    stop:    { trackId? },
    pause:   { trackId? },
    resume:  { trackId? },
    volume:  { trackId?, volume },
    loop:    { trackId?, loop },
    setOutput: { outputDevice, trackId? }
  },
  states: {
    playing, paused, volume, balance, tracks, timestamp, lastCommand, lastCommandTime
  }
}
```

- `trackId` is `number 0..10` (**11 slots**, not 8).
- `volume` is `number 0..100` (**integer percent**, not 0.0–1.0). Internal math uses float; conversion at the MQTT boundary.
- `balance` is `number 0..1` (0 = full left, 0.5 = center, 1 = full right). Applied as stereo gain pair per track.
- `outputDevice` is `'hdmi' | 'speaker'`. In the new single-output architecture this is **global** (startup env var + `setOutput` switches the aplay target by respawning). `trackId` on `setOutput` is accepted but ignored with a warning.
- `url` is either a local file path or an `http(s)` URL. The module must append `?deviceToken=...` when the controller token has been received (mirroring existing behavior) before downloading.

### SDK API (`egos-module-sdk/src/mqtt/MQTTClient.js`)

```js
new MQTTClient({ clientId, devices: [{ id, type, name }] })
client.onOutputMessage(deviceId, (message) => { /* {command, parameters} */ })
client.onMessage(topic, handler)              // for `${clientId}/controller/token`
client.publishDeviceStateMessage(deviceId, state)
client.publishOutputErrorMessage(deviceId, err)
client.cleanup()
```

### Hardware constraints (Pi Zero 2W)

- 512 MB RAM. Keep in-memory WAVs small (warn on files > 20 MB; that's ~2 minutes of stereo 16-bit PCM at 44.1 kHz).
- Quad A53 @ 1 GHz. Summing 11 × 4 KB buffers every 23 ms is trivial (<1% CPU). Disk I/O for streamed WAVs is the real ceiling.
- WM8960 HAT needs MCLK workaround → keep `asound.conf` dmix → write to ALSA device `default`.
- `aplay -D default -f S16_LE -r 44100 -c 2 -q` is the sink command.

---

## File Structure

### Created

| Path | Responsibility |
|---|---|
| `src/config.js` | Loads env vars (`ALSA_DEVICE`, `MAX_TRACKS`, `SAMPLES_DIR`, `BUFFER_FRAMES`, `CLIENT_ID`, `LOG_LEVEL`) with defaults. Exports a frozen config object. |
| `src/constants.js` | Audio format constants: `SAMPLE_RATE=44100`, `CHANNELS=2`, `BYTES_PER_SAMPLE=2`, `BYTES_PER_FRAME=4`, `BUFFER_FRAMES=1024`, `BUFFER_BYTES=4096`, `BUFFER_INTERVAL_MS≈23.2`. |
| `src/wav-decoder.js` | Pure function: parse a WAV file buffer → `{ sampleRate, channels, bitsPerSample, pcm: Buffer }`. Throws on non-PCM, unsupported bit depth, or malformed header. Converts mono → stereo at load time. |
| `src/ring-buffer.js` | Fixed-size circular Buffer for per-track PCM. API: `write(chunk)`, `read(nBytes) → Buffer`, `available`, `free`, `clear()`. Handles wraparound. |
| `src/limiter.js` | Stateful peak limiter: `process(int32Acc, frames) → Int16Array`. Soft-knee, reduces gain when `|sample| > threshold`, releases over time. |
| `src/mixer.js` | `Mixer extends EventEmitter`. Owns aplay child process, mix loop (`setInterval`), track slot array, master volume. Methods: `start()`, `stop()`, `setTrack(slot, track)`, `clearTrack(slot)`, `getTrack(slot)`, `setMasterVolume(v)`, `setOutputDevice(name)`, `getState()`. |
| `src/track.js` | `Track` base class: `id`, `slot`, `source`, `volume`, `balance`, `loop`, `paused`, `url`. Abstract `readFrames(nFrames) → Buffer` and `stop()`. |
| `src/sample-source.js` | `SampleSource extends Track`. Backed by an in-memory PCM Buffer; tracks a byte offset; supports loop by wrapping offset to 0. |
| `src/stream-source.js` | `StreamSource extends Track`. Uses `fs.createReadStream(filePath, {highWaterMark: BUFFER_BYTES*4})` piped into a `RingBuffer`. On stream end: loop → re-open; else → emit `'trackComplete'`. Handles stream errors → emit `'error'`. |
| `src/url-resolver.js` | Downloads `http(s)` URLs to a temp WAV file with device-token query string; caches by MD5 of the effective URL under `os.tmpdir()/egos-av-cache/`; returns a local file path. Reuses `data/audio` when a `file://` or bare path is passed. |
| `src/sample-loader.js` | On startup, scans `SAMPLES_DIR` recursively for `*.wav`, decodes each via `wav-decoder`, stores in `Map<name, pcmBuffer>` where `name` is the path relative to the samples dir (without extension). Emits warnings for files larger than the configured threshold. |
| `src/mqtt-handler.js` | `MQTTHandler`. Takes a `Mixer` + a `MQTTClient`. Translates EGOS audio commands to mixer calls, converts `volume 0..100 ↔ 0..1`, publishes state on every change (and on a 1 s heartbeat). Handles controller token via `onMessage` for URL signing. |
| `module-av.js` | Thin entrypoint (**replaces** the existing one). Constructs config, Mixer, MQTTClient, MQTTHandler; handles SIGINT/SIGTERM → graceful shutdown (stop mixer, cleanup mqtt, exit). |
| `src/__tests__/wav-decoder.test.js` | Unit tests for WAV parsing (valid, mono, malformed, unsupported rate, unsupported depth). |
| `src/__tests__/ring-buffer.test.js` | Unit tests for ring buffer (write/read, wraparound, overflow, underflow, clear). |
| `src/__tests__/limiter.test.js` | Unit tests for limiter (pass-through under threshold, attenuation over threshold, stereo independence). |
| `src/__tests__/mixer.test.js` | Unit tests for mix loop summing with a fake `aplay` sink and fake tracks (no real ALSA). |
| `src/__tests__/sample-source.test.js` | Unit tests for `SampleSource` offset, loop wrap, stop. |
| `src/__tests__/mqtt-handler.test.js` | Unit tests for command translation with a fake MQTTClient and fake Mixer. |
| `src/__tests__/helpers/fake-aplay.js` | Test helper: a `Writable` stream that records all bytes written, exposing them for assertions. Mixer accepts an injectable sink for testability. |
| `src/__tests__/helpers/wav-fixture.js` | Test helper: builds in-memory WAV buffers (valid RIFF header + PCM body of a ramp) for deterministic decoder/loader tests. |
| `docs/ARCHITECTURE.md` | Short architecture doc: data flow diagram, file responsibilities, known limits, troubleshooting. |
| `docs/PI-INTEGRATION-TEST.md` | Manual integration test checklist for the Pi. |

### Modified

| Path | Change |
|---|---|
| `package.json` | Add `jest` as devDependency; add `test` script (`jest`) and `start` script (`node module-av.js`). Keep `uuid` and `egos-module-sdk`. Bump version to `2.0.0`. |
| `.gitignore` | Add `logs/`, `tmp-cache/`, `*.log`. |

### Deleted

| Path | Reason |
|---|---|
| `components/output/audio.js` | Replaced by `src/mixer.js` + `src/track.js` + `src/sample-source.js` + `src/stream-source.js`. |
| `components/output/video.js` | Audio-only refactor. |
| `components/output/touchscreen.js` | Audio-only refactor. |
| `components/` (empty dir after above) | Cleanup. |

### Kept unchanged

- `configuration/asound.conf`
- `configuration/Waveshare-HAT-Audio-Setup.md`
- `configuration/autostart`, `kiosk.service`, `*.sh` — leave alone (system-level).
- `data/audio/` — WAV asset cache directory, used at runtime.

---

## Task Ordering & Dependencies

```
Task 0 (scaffolding) → Task 1 (config) → Task 2 (wav-decoder) → Task 3 (ring-buffer)
                                                                       ↓
                                          Task 4 (limiter)     Task 5 (sample-source)
                                                 ↓                        ↓
                                              Task 6 (stream-source) ←————┘
                                                 ↓
                                              Task 7 (mixer core + mix loop)
                                                 ↓
                                              Task 8 (sample-loader)
                                                 ↓
                                              Task 9 (url-resolver)
                                                 ↓
                                              Task 10 (mqtt-handler)
                                                 ↓
                                              Task 11 (entrypoint + lifecycle)
                                                 ↓
                                              Task 12 (delete old files)
                                                 ↓
                                              Task 13 (architecture doc)
                                                 ↓
                                              Task 14 (pi integration test checklist)
```

Every task ends with a commit. Every task where code is added starts with a failing test. Every task runs `npm test` before committing.

---

## Task 0: Scaffolding, test harness, branch setup

**Files:**
- Modify: `package.json`
- Create: `.gitignore` (or modify if exists)
- Create: `src/` (directory)
- Create: `src/__tests__/` (directory)
- Create: `src/__tests__/smoke.test.js`

- [ ] **Step 1: Verify we're on the feature branch**

Run: `git rev-parse --abbrev-ref HEAD`
Expected: `feature/rpi-waveshare-audio`

- [ ] **Step 2: Add jest and update package.json scripts**

Replace `package.json` with:

```json
{
  "name": "egos-module-av",
  "version": "2.0.0",
  "description": "EGOS audio module — Pi Zero 2W + Waveshare WM8960 software mixer",
  "main": "module-av.js",
  "scripts": {
    "test": "jest --colors",
    "test:watch": "jest --watch",
    "start": "node module-av.js"
  },
  "dependencies": {
    "egos-module-sdk": "file:../egos-module-sdk",
    "uuid": "^11.1.0"
  },
  "devDependencies": {
    "jest": "^29.7.0"
  },
  "engines": {
    "node": ">=20.0.0"
  },
  "jest": {
    "testEnvironment": "node",
    "testMatch": ["**/__tests__/**/*.test.js"]
  }
}
```

- [ ] **Step 3: Install jest**

Run: `npm install`
Expected: jest added to node_modules, no errors.

- [ ] **Step 4: Write smoke test**

Create `src/__tests__/smoke.test.js`:

```js
describe('smoke', () => {
  it('runs jest', () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 5: Run test**

Run: `npm test`
Expected: 1 passed.

- [ ] **Step 6: Update .gitignore**

Ensure `.gitignore` contains:

```
node_modules/
logs/
*.log
tmp-cache/
.DS_Store
```

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json .gitignore src/__tests__/smoke.test.js
git commit -m "chore: scaffold jest test harness on feature branch"
```

---

## Task 1: Config module

**Files:**
- Create: `src/config.js`
- Create: `src/constants.js`
- Create: `src/__tests__/config.test.js`

- [ ] **Step 1: Write failing test**

Create `src/__tests__/config.test.js`:

```js
describe('config', () => {
  const ORIG_ENV = process.env;
  beforeEach(() => { jest.resetModules(); process.env = { ...ORIG_ENV }; });
  afterAll(() => { process.env = ORIG_ENV; });

  it('returns defaults when env vars are absent', () => {
    delete process.env.ALSA_DEVICE;
    delete process.env.MAX_TRACKS;
    delete process.env.SAMPLES_DIR;
    delete process.env.CLIENT_ID;
    const config = require('../config');
    expect(config.alsaDevice).toBe('default');
    expect(config.maxTracks).toBe(11);
    expect(config.samplesDir).toMatch(/data\/audio$/);
    expect(config.clientId).toBe('av-0000');
    expect(config.bufferFrames).toBe(1024);
  });

  it('reads overrides from env', () => {
    process.env.ALSA_DEVICE = 'plughw:1,0';
    process.env.MAX_TRACKS = '8';
    process.env.CLIENT_ID = 'av-test';
    const config = require('../config');
    expect(config.alsaDevice).toBe('plughw:1,0');
    expect(config.maxTracks).toBe(8);
    expect(config.clientId).toBe('av-test');
  });

  it('is frozen', () => {
    const config = require('../config');
    expect(() => { config.alsaDevice = 'x'; }).toThrow();
  });
});
```

- [ ] **Step 2: Verify test fails**

Run: `npm test -- config.test.js`
Expected: FAIL — `Cannot find module '../config'`.

- [ ] **Step 3: Create constants**

Create `src/constants.js`:

```js
module.exports = Object.freeze({
  SAMPLE_RATE: 44100,
  CHANNELS: 2,
  BYTES_PER_SAMPLE: 2,
  BYTES_PER_FRAME: 4,
  BUFFER_FRAMES: 1024,
  BUFFER_BYTES: 4096,
  BUFFER_INTERVAL_MS: 1000 * 1024 / 44100,
});
```

- [ ] **Step 4: Create config**

Create `src/config.js`:

```js
const path = require('path');
const { BUFFER_FRAMES } = require('./constants');

const config = Object.freeze({
  clientId: process.env.CLIENT_ID || 'av-0000',
  alsaDevice: process.env.ALSA_DEVICE || 'default',
  maxTracks: parseInt(process.env.MAX_TRACKS || '11', 10),
  samplesDir: process.env.SAMPLES_DIR || path.resolve(__dirname, '..', 'data', 'audio'),
  bufferFrames: parseInt(process.env.BUFFER_FRAMES || String(BUFFER_FRAMES), 10),
  logLevel: process.env.LOG_LEVEL || 'info',
  maxSampleSizeBytes: parseInt(process.env.MAX_SAMPLE_SIZE_BYTES || String(20 * 1024 * 1024), 10),
});

module.exports = config;
```

- [ ] **Step 5: Run tests**

Run: `npm test -- config.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/config.js src/constants.js src/__tests__/config.test.js
git commit -m "feat: config + audio format constants"
```

---

## Task 2: WAV decoder

**Files:**
- Create: `src/wav-decoder.js`
- Create: `src/__tests__/helpers/wav-fixture.js`
- Create: `src/__tests__/wav-decoder.test.js`

**Scope:** Parse canonical RIFF/WAVE PCM. **Supported:** 16-bit signed little-endian, 1 or 2 channels, 44100 Hz. **Reject everything else** with a clear error — game-sync is responsible for pre-conversion. Mono → stereo is duplicated sample-by-sample at load time.

- [ ] **Step 1: Write wav-fixture helper**

Create `src/__tests__/helpers/wav-fixture.js`:

```js
// Build a minimal valid PCM WAV buffer in memory for tests.
function makeWav({ sampleRate = 44100, channels = 2, bitsPerSample = 16, frames = 100 } = {}) {
  const byteRate = sampleRate * channels * bitsPerSample / 8;
  const blockAlign = channels * bitsPerSample / 8;
  const dataSize = frames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);             // fmt chunk size
  buf.writeUInt16LE(1, 20);              // PCM format
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  // Fill data with a simple ramp so tests can assert content.
  for (let i = 0; i < frames * channels; i++) {
    buf.writeInt16LE((i % 32767) - 16384, 44 + i * 2);
  }
  return buf;
}
module.exports = { makeWav };
```

- [ ] **Step 2: Write failing tests**

Create `src/__tests__/wav-decoder.test.js`:

```js
const { decodeWav } = require('../wav-decoder');
const { makeWav } = require('./helpers/wav-fixture');

describe('wav-decoder', () => {
  it('decodes a valid stereo 44.1k 16-bit WAV', () => {
    const wav = makeWav({ frames: 100 });
    const result = decodeWav(wav);
    expect(result.sampleRate).toBe(44100);
    expect(result.channels).toBe(2);
    expect(result.bitsPerSample).toBe(16);
    expect(result.pcm.length).toBe(100 * 2 * 2);
  });

  it('upconverts mono to stereo by duplication', () => {
    const wav = makeWav({ channels: 1, frames: 50 });
    const result = decodeWav(wav);
    expect(result.channels).toBe(2);
    expect(result.pcm.length).toBe(50 * 2 * 2);
    expect(result.pcm.readInt16LE(0)).toBe(result.pcm.readInt16LE(2));
  });

  it('rejects non-RIFF input', () => {
    const junk = Buffer.alloc(44, 0xff);
    expect(() => decodeWav(junk)).toThrow(/RIFF/);
  });

  it('rejects non-PCM format code', () => {
    const wav = makeWav();
    wav.writeUInt16LE(3, 20); // IEEE float
    expect(() => decodeWav(wav)).toThrow(/PCM/);
  });

  it('rejects unsupported sample rate', () => {
    const wav = makeWav({ sampleRate: 48000 });
    expect(() => decodeWav(wav)).toThrow(/44100/);
  });

  it('rejects unsupported bit depth', () => {
    const wav = makeWav({ bitsPerSample: 24 });
    expect(() => decodeWav(wav)).toThrow(/16-bit/);
  });

  it('rejects truncated data', () => {
    const wav = makeWav();
    expect(() => decodeWav(wav.subarray(0, 40))).toThrow(/truncat/i);
  });
});
```

- [ ] **Step 3: Verify tests fail**

Run: `npm test -- wav-decoder.test.js`
Expected: FAIL (module missing).

- [ ] **Step 4: Implement wav-decoder**

Create `src/wav-decoder.js`:

```js
const { SAMPLE_RATE } = require('./constants');

function decodeWav(buf) {
  if (buf.length < 44) throw new Error('WAV truncated: header too small');
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Not a RIFF file');
  if (buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAVE file');
  if (buf.toString('ascii', 12, 16) !== 'fmt ') throw new Error('Missing fmt chunk');

  const fmtSize = buf.readUInt32LE(16);
  const format = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);

  if (format !== 1) throw new Error(`Only PCM (format 1) supported, got format ${format}`);
  if (bitsPerSample !== 16) throw new Error(`Only 16-bit PCM supported, got ${bitsPerSample}-bit`);
  if (sampleRate !== SAMPLE_RATE) throw new Error(`Only 44100 Hz supported, got ${sampleRate}`);
  if (channels !== 1 && channels !== 2) throw new Error(`Only mono/stereo supported, got ${channels} channels`);

  // Locate data chunk (may not be immediately after fmt if extra chunks are present)
  let offset = 20 + fmtSize;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      const end = offset + 8 + size;
      if (end > buf.length) throw new Error('WAV truncated: data chunk extends past buffer');
      let pcm = buf.subarray(offset + 8, end);
      if (channels === 1) {
        const stereo = Buffer.alloc(pcm.length * 2);
        for (let i = 0; i < pcm.length; i += 2) {
          const sample = pcm.readInt16LE(i);
          stereo.writeInt16LE(sample, i * 2);
          stereo.writeInt16LE(sample, i * 2 + 2);
        }
        pcm = stereo;
      }
      return { sampleRate, channels: 2, bitsPerSample, pcm };
    }
    offset += 8 + size;
  }
  throw new Error('WAV truncated: no data chunk found');
}

module.exports = { decodeWav };
```

- [ ] **Step 5: Run tests**

Run: `npm test -- wav-decoder.test.js`
Expected: 7 passed.

- [ ] **Step 6: Commit**

```bash
git add src/wav-decoder.js src/__tests__/wav-decoder.test.js src/__tests__/helpers/wav-fixture.js
git commit -m "feat: WAV decoder (PCM16 mono/stereo @ 44.1kHz)"
```

---

## Task 3: Ring buffer

**Files:**
- Create: `src/ring-buffer.js`
- Create: `src/__tests__/ring-buffer.test.js`

**Purpose:** Absorb timing jitter between the file-stream reader (chunky, bursty) and the mix loop (steady 23 ms tick). Per-track, byte-oriented, fixed capacity.

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/ring-buffer.test.js`:

```js
const RingBuffer = require('../ring-buffer');

describe('RingBuffer', () => {
  it('reports empty on creation', () => {
    const rb = new RingBuffer(16);
    expect(rb.available).toBe(0);
    expect(rb.free).toBe(16);
  });

  it('writes and reads linearly', () => {
    const rb = new RingBuffer(16);
    rb.write(Buffer.from([1, 2, 3, 4]));
    expect(rb.available).toBe(4);
    const out = rb.read(4);
    expect(Array.from(out)).toEqual([1, 2, 3, 4]);
    expect(rb.available).toBe(0);
  });

  it('wraps around correctly', () => {
    const rb = new RingBuffer(8);
    rb.write(Buffer.from([1, 2, 3, 4, 5, 6]));
    rb.read(4); // now writeIdx=6, readIdx=4, available=2
    rb.write(Buffer.from([7, 8, 9, 10])); // wraps
    expect(rb.available).toBe(6);
    const out = rb.read(6);
    expect(Array.from(out)).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it('rejects writes exceeding free space', () => {
    const rb = new RingBuffer(4);
    expect(() => rb.write(Buffer.from([1, 2, 3, 4, 5]))).toThrow(/overflow/);
  });

  it('returns null on under-read', () => {
    const rb = new RingBuffer(8);
    rb.write(Buffer.from([1, 2]));
    expect(rb.read(4)).toBeNull();
  });

  it('clears state', () => {
    const rb = new RingBuffer(8);
    rb.write(Buffer.from([1, 2, 3]));
    rb.clear();
    expect(rb.available).toBe(0);
    expect(rb.free).toBe(8);
  });
});
```

- [ ] **Step 2: Verify tests fail**

Run: `npm test -- ring-buffer.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement ring buffer**

Create `src/ring-buffer.js`:

```js
class RingBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.buf = Buffer.alloc(capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.size = 0;
  }
  get available() { return this.size; }
  get free() { return this.capacity - this.size; }

  write(chunk) {
    if (chunk.length > this.free) throw new Error(`RingBuffer overflow: need ${chunk.length}, free ${this.free}`);
    const firstPart = Math.min(chunk.length, this.capacity - this.writeIdx);
    chunk.copy(this.buf, this.writeIdx, 0, firstPart);
    if (firstPart < chunk.length) chunk.copy(this.buf, 0, firstPart);
    this.writeIdx = (this.writeIdx + chunk.length) % this.capacity;
    this.size += chunk.length;
  }

  read(n) {
    if (n > this.size) return null;
    const out = Buffer.alloc(n);
    const firstPart = Math.min(n, this.capacity - this.readIdx);
    this.buf.copy(out, 0, this.readIdx, this.readIdx + firstPart);
    if (firstPart < n) this.buf.copy(out, firstPart, 0, n - firstPart);
    this.readIdx = (this.readIdx + n) % this.capacity;
    this.size -= n;
    return out;
  }

  clear() {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.size = 0;
  }
}
module.exports = RingBuffer;
```

- [ ] **Step 4: Run tests**

Run: `npm test -- ring-buffer.test.js`
Expected: 6 passed.

- [ ] **Step 5: Commit**

```bash
git add src/ring-buffer.js src/__tests__/ring-buffer.test.js
git commit -m "feat: per-track ring buffer"
```

---

## Task 4: Peak limiter

**Files:**
- Create: `src/limiter.js`
- Create: `src/__tests__/limiter.test.js`

**Purpose:** Master-bus peak limiter that reduces gain when summed output exceeds the int16 range. Stateful (attack/release). Operates on an Int32Array (raw accumulator) and writes into an Int16Array (clamped output).

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/limiter.test.js`:

```js
const { Limiter } = require('../limiter');

describe('Limiter', () => {
  it('passes samples through unchanged when below threshold', () => {
    const lim = new Limiter();
    const acc = new Int32Array([100, -200, 300, -400]);
    const out = lim.process(acc, 2); // 2 frames stereo
    expect(Array.from(out)).toEqual([100, -200, 300, -400]);
  });

  it('attenuates samples above int16 max', () => {
    const lim = new Limiter();
    const acc = new Int32Array([65000, 0, 0, 0]);
    const out = lim.process(acc, 2);
    expect(out[0]).toBeLessThan(65000);
    expect(out[0]).toBeLessThanOrEqual(32767);
    expect(out[0]).toBeGreaterThan(0);
  });

  it('clamps to int16 range as a hard safety net', () => {
    const lim = new Limiter();
    const acc = new Int32Array([999999, -999999, 0, 0]);
    const out = lim.process(acc, 2);
    expect(out[0]).toBeLessThanOrEqual(32767);
    expect(out[1]).toBeGreaterThanOrEqual(-32768);
  });

  it('gain recovers after peak (release)', () => {
    const lim = new Limiter();
    lim.process(new Int32Array([80000, 80000, 0, 0]), 2);
    for (let i = 0; i < 1000; i++) lim.process(new Int32Array(4), 2);
    expect(lim.gain).toBeGreaterThan(0.99);
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- limiter.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `src/limiter.js`:

```js
const THRESHOLD = 30000;
const ATTACK = 0.3;
const RELEASE = 0.00005;

class Limiter {
  constructor() {
    this.gain = 1.0;
  }

  process(acc, frames) {
    const out = new Int16Array(frames * 2);
    for (let i = 0; i < frames * 2; i++) {
      const raw = acc[i];
      const peak = Math.abs(raw);
      const limit = THRESHOLD / this.gain;
      if (peak > limit) {
        const target = THRESHOLD / peak;
        this.gain = this.gain + (target - this.gain) * ATTACK;
      } else if (this.gain < 1) {
        this.gain = Math.min(1, this.gain + RELEASE);
      }
      let s = Math.round(raw * this.gain);
      if (s > 32767) s = 32767;
      else if (s < -32768) s = -32768;
      out[i] = s;
    }
    return out;
  }
}

module.exports = { Limiter };
```

- [ ] **Step 4: Run tests**

Run: `npm test -- limiter.test.js`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add src/limiter.js src/__tests__/limiter.test.js
git commit -m "feat: master-bus peak limiter"
```

---

## Task 5: SampleSource (in-memory PCM playback)

**Files:**
- Create: `src/track.js`
- Create: `src/sample-source.js`
- Create: `src/__tests__/sample-source.test.js`

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/sample-source.test.js`:

```js
const { SampleSource } = require('../sample-source');
const { BYTES_PER_FRAME } = require('../constants');

describe('SampleSource', () => {
  const makePcm = (nFrames) => {
    const b = Buffer.alloc(nFrames * BYTES_PER_FRAME);
    for (let i = 0; i < nFrames; i++) {
      b.writeInt16LE(i, i * BYTES_PER_FRAME);
      b.writeInt16LE(i, i * BYTES_PER_FRAME + 2);
    }
    return b;
  };

  it('reads frames in order and emits trackComplete at end', () => {
    const src = new SampleSource({ id: 't1', pcm: makePcm(10), loop: false });
    const done = jest.fn();
    src.on('trackComplete', done);
    const a = src.readFrames(4);
    expect(a.length).toBe(4 * BYTES_PER_FRAME);
    const b = src.readFrames(4);
    expect(b.length).toBe(4 * BYTES_PER_FRAME);
    const c = src.readFrames(4);
    expect(c.length).toBe(4 * BYTES_PER_FRAME);
    expect(done).toHaveBeenCalled();
  });

  it('wraps around when loop=true', () => {
    const src = new SampleSource({ id: 't1', pcm: makePcm(4), loop: true });
    const out = src.readFrames(10);
    expect(out.length).toBe(10 * BYTES_PER_FRAME);
    expect(out.readInt16LE(4 * BYTES_PER_FRAME)).toBe(0);
  });

  it('pauses returning silence', () => {
    const src = new SampleSource({ id: 't1', pcm: makePcm(10) });
    src.paused = true;
    const out = src.readFrames(2);
    expect(out.equals(Buffer.alloc(2 * BYTES_PER_FRAME))).toBe(true);
  });

  it('stop emits stop event', () => {
    const src = new SampleSource({ id: 't1', pcm: makePcm(10) });
    const spy = jest.fn();
    src.on('stop', spy);
    src.stop();
    expect(spy).toHaveBeenCalled();
    expect(src.stopped).toBe(true);
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- sample-source.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement Track base**

Create `src/track.js`:

```js
const EventEmitter = require('events');
const { BYTES_PER_FRAME } = require('./constants');

class Track extends EventEmitter {
  constructor({ id, slot = null, url = null, volume = 1.0, balance = 0.5, loop = false }) {
    super();
    this.id = id;
    this.slot = slot;
    this.url = url;
    this.volume = volume;
    this.balance = balance;
    this.loop = loop;
    this.paused = false;
    this.stopped = false;
  }
  // Subclasses override. Must always return a Buffer of exactly nFrames * BYTES_PER_FRAME bytes.
  readFrames(_nFrames) { throw new Error('not implemented'); }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.emit('stop', { id: this.id, url: this.url, slot: this.slot });
  }
  silence(nFrames) { return Buffer.alloc(nFrames * BYTES_PER_FRAME); }
}

module.exports = { Track };
```

- [ ] **Step 4: Implement SampleSource**

Create `src/sample-source.js`:

```js
const { Track } = require('./track');
const { BYTES_PER_FRAME } = require('./constants');

class SampleSource extends Track {
  constructor(opts) {
    super(opts);
    this.pcm = opts.pcm;
    this.offset = 0;
    this.completed = false;
  }

  readFrames(nFrames) {
    if (this.paused || this.stopped || this.completed) return this.silence(nFrames);
    const needBytes = nFrames * BYTES_PER_FRAME;
    const out = Buffer.alloc(needBytes);
    let written = 0;
    while (written < needBytes) {
      const remain = this.pcm.length - this.offset;
      const take = Math.min(needBytes - written, remain);
      if (take > 0) {
        this.pcm.copy(out, written, this.offset, this.offset + take);
        this.offset += take;
        written += take;
      }
      if (this.offset >= this.pcm.length) {
        if (this.loop) {
          this.offset = 0;
        } else {
          this.completed = true;
          this.emit('trackComplete', { id: this.id, url: this.url, slot: this.slot });
          break;
        }
      }
    }
    return out;
  }
}

module.exports = { SampleSource };
```

- [ ] **Step 5: Run tests**

Run: `npm test -- sample-source.test.js`
Expected: 4 passed.

- [ ] **Step 6: Commit**

```bash
git add src/track.js src/sample-source.js src/__tests__/sample-source.test.js
git commit -m "feat: Track base + SampleSource (in-memory PCM playback)"
```

---

## Task 6: StreamSource (disk-streamed WAV)

**Files:**
- Create: `src/stream-source.js`
- Create: `src/__tests__/stream-source.test.js`

**Behaviour:** Open a `fs.createReadStream` on the WAV file, *skip the 44-byte header* (we already know the format), pipe chunks into a `RingBuffer` of 8 × buffer size, `readFrames` pulls from the ring buffer, returns silence padding if under-full (rather than blocking the mix loop). On stream end: if `loop`, re-open; else emit `trackComplete`.

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/stream-source.test.js`:

```js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { StreamSource } = require('../stream-source');
const { makeWav } = require('./helpers/wav-fixture');
const { BYTES_PER_FRAME } = require('../constants');

describe('StreamSource', () => {
  let tmpFile;
  beforeEach(() => {
    tmpFile = path.join(os.tmpdir(), `test-${Date.now()}-${Math.random()}.wav`);
    fs.writeFileSync(tmpFile, makeWav({ frames: 200 }));
  });
  afterEach(() => { try { fs.unlinkSync(tmpFile); } catch {} });

  it('reads frames from a WAV file on disk', (done) => {
    const src = new StreamSource({ id: 't1', filePath: tmpFile, loop: false });
    setTimeout(() => {
      const out = src.readFrames(4);
      expect(out.length).toBe(4 * BYTES_PER_FRAME);
      src.stop();
      done();
    }, 100); // let the file stream prime the ring buffer
  });

  it('returns silence when buffer not yet primed', () => {
    const src = new StreamSource({ id: 't1', filePath: tmpFile });
    const out = src.readFrames(4);
    expect(out.equals(Buffer.alloc(4 * BYTES_PER_FRAME))).toBe(true);
    src.stop();
  });

  it('emits trackComplete after stream drain when loop=false', (done) => {
    const src = new StreamSource({ id: 't1', filePath: tmpFile, loop: false });
    src.on('trackComplete', () => { src.stop(); done(); });
    const pump = setInterval(() => { src.readFrames(32); }, 5);
    setTimeout(() => clearInterval(pump), 2000);
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- stream-source.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `src/stream-source.js`:

```js
const fs = require('fs');
const { Track } = require('./track');
const RingBuffer = require('./ring-buffer');
const { BUFFER_BYTES, BYTES_PER_FRAME } = require('./constants');

const WAV_HEADER_BYTES = 44;
const RING_CAPACITY = BUFFER_BYTES * 8;

class StreamSource extends Track {
  constructor(opts) {
    super(opts);
    this.filePath = opts.filePath;
    this.ring = new RingBuffer(RING_CAPACITY);
    this.eof = false;
    this._pendingOverflow = null;
    this._completedFired = false;
    this._openStream();
  }

  _openStream() {
    this.eof = false;
    this.ring.clear();
    this.readStream = fs.createReadStream(this.filePath, {
      start: WAV_HEADER_BYTES,
      highWaterMark: BUFFER_BYTES * 4,
    });
    this.readStream.on('data', (chunk) => {
      if (this.ring.free < chunk.length) {
        const room = this.ring.free;
        if (room > 0) this.ring.write(chunk.subarray(0, room));
        this._pendingOverflow = chunk.subarray(room);
        this.readStream.pause();
      } else {
        this.ring.write(chunk);
      }
      if (this.ring.free < BUFFER_BYTES * 2) this.readStream.pause();
    });
    this.readStream.on('end', () => {
      this.eof = true;
    });
    this.readStream.on('error', (err) => {
      this.emit('error', { id: this.id, error: err.message, slot: this.slot });
      this.stop();
    });
  }

  _drain() {
    if (!this.readStream || this.stopped) return;
    if (this._pendingOverflow && this.ring.free >= this._pendingOverflow.length) {
      this.ring.write(this._pendingOverflow);
      this._pendingOverflow = null;
    }
    if (this.ring.free > BUFFER_BYTES * 2 && this.readStream.isPaused()) {
      this.readStream.resume();
    }
  }

  readFrames(nFrames) {
    if (this.paused || this.stopped) return this.silence(nFrames);
    const need = nFrames * BYTES_PER_FRAME;
    if (this.ring.available >= need) {
      const out = this.ring.read(need);
      this._drain();
      return out;
    }
    const out = Buffer.alloc(need);
    if (this.ring.available > 0) {
      const partial = this.ring.read(this.ring.available);
      if (partial) partial.copy(out, 0);
    }
    this._drain();
    if (this.eof && this.ring.available === 0) {
      if (this.loop) {
        this._openStream();
      } else if (!this._completedFired) {
        this._completedFired = true;
        this.emit('trackComplete', { id: this.id, url: this.url, slot: this.slot });
      }
    }
    return out;
  }

  stop() {
    if (this.stopped) return;
    if (this.readStream) {
      this.readStream.destroy();
      this.readStream = null;
    }
    super.stop();
  }
}

module.exports = { StreamSource };
```

- [ ] **Step 4: Run tests**

Run: `npm test -- stream-source.test.js`
Expected: 3 passed. (Slow — up to 2 s.)

- [ ] **Step 5: Commit**

```bash
git add src/stream-source.js src/__tests__/stream-source.test.js
git commit -m "feat: StreamSource (disk-streamed WAV with ring buffer)"
```

---

## Task 7: Mixer core + mix loop

**Files:**
- Create: `src/mixer.js`
- Create: `src/__tests__/helpers/fake-aplay.js`
- Create: `src/__tests__/mixer.test.js`

**Responsibilities:**
- Own an injectable output sink (real `aplay` in production, a fake `Writable` in tests).
- Hold a fixed-size array of track slots (default 11, one per `trackId 0..10`).
- `setTrack(slot, track)` replaces any existing track in that slot (calls `.stop()` on the old one).
- Mix loop runs on `setInterval(BUFFER_INTERVAL_MS)` and, on each tick, for every slot: calls `track.readFrames(BUFFER_FRAMES)`, applies float `volume` and stereo `balance`, sums into an Int32Array accumulator, runs through `Limiter`, writes an Int16 Buffer to the sink.
- `start()` spawns aplay (or uses injected sink); `stop()` clears all slots, stops the loop, destroys the sink.
- Backpressure: if `sink.write()` returns false, skip writing next tick.

- [ ] **Step 1: Write fake-aplay helper**

Create `src/__tests__/helpers/fake-aplay.js`:

```js
const { Writable } = require('stream');

class FakeAplay extends Writable {
  constructor() {
    super();
    this.chunks = [];
  }
  _write(chunk, enc, cb) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
  get totalBytes() { return this.chunks.reduce((a, c) => a + c.length, 0); }
  concat() { return Buffer.concat(this.chunks); }
}

module.exports = { FakeAplay };
```

- [ ] **Step 2: Write failing mixer tests**

Create `src/__tests__/mixer.test.js`:

```js
jest.useFakeTimers();
const { Mixer } = require('../mixer');
const { SampleSource } = require('../sample-source');
const { FakeAplay } = require('./helpers/fake-aplay');
const { BYTES_PER_FRAME, BUFFER_FRAMES, BUFFER_BYTES } = require('../constants');

const makePcm = (nFrames, sampleValue) => {
  const b = Buffer.alloc(nFrames * BYTES_PER_FRAME);
  for (let i = 0; i < nFrames; i++) {
    b.writeInt16LE(sampleValue, i * BYTES_PER_FRAME);
    b.writeInt16LE(sampleValue, i * BYTES_PER_FRAME + 2);
  }
  return b;
};

describe('Mixer', () => {
  let sink, mixer;
  beforeEach(() => {
    sink = new FakeAplay();
    mixer = new Mixer({ maxTracks: 4, sink });
    mixer.start();
  });
  afterEach(() => { mixer.stop(); });

  it('writes silence to sink when no tracks active', () => {
    jest.advanceTimersByTime(30);
    expect(sink.totalBytes).toBe(BUFFER_BYTES);
    expect(sink.concat().equals(Buffer.alloc(BUFFER_BYTES))).toBe(true);
  });

  it('writes a single track through to sink', () => {
    const src = new SampleSource({ id: 't', pcm: makePcm(BUFFER_FRAMES * 2, 1000), loop: false });
    mixer.setTrack(0, src);
    jest.advanceTimersByTime(30);
    const out = sink.concat();
    expect(out.readInt16LE(0)).toBe(1000);
  });

  it('sums two tracks', () => {
    mixer.setTrack(0, new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) }));
    mixer.setTrack(1, new SampleSource({ id: 'b', pcm: makePcm(BUFFER_FRAMES * 2, 2000) }));
    jest.advanceTimersByTime(30);
    expect(sink.concat().readInt16LE(0)).toBe(3000);
  });

  it('applies per-track volume', () => {
    mixer.setTrack(0, new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 10000), volume: 0.5 }));
    jest.advanceTimersByTime(30);
    expect(sink.concat().readInt16LE(0)).toBeCloseTo(5000, -2);
  });

  it('replacing a slot stops the previous track', () => {
    const a = new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) });
    const stopSpy = jest.fn();
    a.on('stop', stopSpy);
    mixer.setTrack(0, a);
    mixer.setTrack(0, new SampleSource({ id: 'b', pcm: makePcm(BUFFER_FRAMES * 2, 2000) }));
    expect(stopSpy).toHaveBeenCalled();
  });

  it('clearTrack stops the track and frees the slot', () => {
    const a = new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) });
    mixer.setTrack(0, a);
    mixer.clearTrack(0);
    expect(mixer.getTrack(0)).toBeNull();
  });

  it('getState reflects active tracks', () => {
    mixer.setTrack(2, new SampleSource({ id: 'x', pcm: makePcm(BUFFER_FRAMES * 2, 500), volume: 0.7 }));
    const state = mixer.getState();
    expect(state.tracks).toHaveLength(1);
    expect(state.tracks[0]).toMatchObject({ slot: 2, id: 'x', volume: 0.7 });
  });
});
```

- [ ] **Step 3: Verify fail**

Run: `npm test -- mixer.test.js`
Expected: FAIL.

- [ ] **Step 4: Implement Mixer**

Create `src/mixer.js`:

```js
const EventEmitter = require('events');
const { spawn } = require('child_process');
const { Limiter } = require('./limiter');
const {
  BUFFER_FRAMES, BUFFER_BYTES, BUFFER_INTERVAL_MS, BYTES_PER_FRAME, CHANNELS, SAMPLE_RATE,
} = require('./constants');

class Mixer extends EventEmitter {
  constructor({ maxTracks = 11, alsaDevice = 'default', sink = null, logger = console } = {}) {
    super();
    this.maxTracks = maxTracks;
    this.alsaDevice = alsaDevice;
    this.slots = new Array(maxTracks).fill(null);
    this.masterVolume = 1.0;
    this.limiter = new Limiter();
    this.logger = logger;
    this.sink = sink;
    this.aplayProc = null;
    this.timer = null;
    this.running = false;
    this._canWrite = true;
  }

  start() {
    if (this.running) return;
    if (!this.sink) {
      this._spawnAplay();
    }
    this.timer = setInterval(() => this._tick(), BUFFER_INTERVAL_MS);
    if (this.timer && this.timer.unref) this.timer.unref();
    this.running = true;
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    for (let i = 0; i < this.slots.length; i++) this.clearTrack(i);
    if (this.aplayProc) {
      try { this.aplayProc.stdin.end(); } catch {}
      try { this.aplayProc.kill(); } catch {}
      this.aplayProc = null;
    }
  }

  _spawnAplay() {
    const args = ['-q', '-D', this.alsaDevice, '-f', 'S16_LE', '-r', String(SAMPLE_RATE), '-c', String(CHANNELS), '-t', 'raw'];
    const proc = spawn('aplay', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    proc.on('error', (err) => {
      this.logger.error('aplay spawn error:', err);
      this.emit('error', err);
    });
    proc.on('exit', (code, sig) => {
      this.logger.warn(`aplay exited code=${code} signal=${sig}`);
      this.aplayProc = null;
      if (this.running) {
        setTimeout(() => { if (this.running) this._spawnAplay(); }, 500);
      }
    });
    proc.stderr.on('data', (d) => this.logger.warn(`aplay: ${d.toString().trim()}`));
    proc.stdin.on('drain', () => { this._canWrite = true; });
    proc.stdin.on('error', () => {});
    this.aplayProc = proc;
    this.sink = proc.stdin;
  }

  setTrack(slot, track) {
    if (slot < 0 || slot >= this.maxTracks) throw new Error(`invalid slot ${slot}`);
    const prev = this.slots[slot];
    if (prev) prev.stop();
    track.slot = slot;
    this.slots[slot] = track;
    this.emit('trackChange', this.getState());
  }

  clearTrack(slot) {
    const prev = this.slots[slot];
    if (prev) { prev.stop(); this.slots[slot] = null; this.emit('trackChange', this.getState()); }
  }

  getTrack(slot) { return this.slots[slot] || null; }

  setMasterVolume(v) { this.masterVolume = Math.max(0, Math.min(1, v)); }

  setOutputDevice(device) {
    if (device === this.alsaDevice) return;
    this.alsaDevice = device;
    if (this.aplayProc) {
      const old = this.aplayProc;
      this.aplayProc = null;
      try { old.stdin.end(); } catch {}
      try { old.kill(); } catch {}
      this._spawnAplay();
    }
  }

  getState() {
    const tracks = [];
    for (let i = 0; i < this.slots.length; i++) {
      const t = this.slots[i];
      if (!t) continue;
      tracks.push({ slot: i, id: t.id, url: t.url, volume: t.volume, balance: t.balance, loop: t.loop, paused: t.paused });
    }
    return {
      masterVolume: this.masterVolume,
      tracks,
      playing: tracks.some((t) => !t.paused),
      paused: tracks.length > 0 && tracks.every((t) => t.paused),
    };
  }

  _tick() {
    if (!this._canWrite) return;
    const acc = new Int32Array(BUFFER_FRAMES * CHANNELS);
    for (let i = 0; i < this.slots.length; i++) {
      const t = this.slots[i];
      if (!t || t.stopped) continue;
      const pcm = t.readFrames(BUFFER_FRAMES);
      if (!pcm) continue;
      const vol = t.volume * this.masterVolume;
      const lGain = vol * (1 - (t.balance ?? 0.5)) * 2;
      const rGain = vol * (t.balance ?? 0.5) * 2;
      for (let f = 0; f < BUFFER_FRAMES; f++) {
        const base = f * BYTES_PER_FRAME;
        const l = pcm.readInt16LE(base);
        const r = pcm.readInt16LE(base + 2);
        acc[f * 2]     += Math.round(l * lGain);
        acc[f * 2 + 1] += Math.round(r * rGain);
      }
    }
    const limited = this.limiter.process(acc, BUFFER_FRAMES);
    const out = Buffer.from(limited.buffer, limited.byteOffset, limited.byteLength);
    const ok = this.sink.write(out);
    if (ok === false) this._canWrite = false;
  }
}

module.exports = { Mixer };
```

- [ ] **Step 5: Run tests**

Run: `npm test -- mixer.test.js`
Expected: 7 passed.

- [ ] **Step 6: Commit**

```bash
git add src/mixer.js src/__tests__/mixer.test.js src/__tests__/helpers/fake-aplay.js
git commit -m "feat: Mixer core with mix loop, per-track volume/balance, limiter"
```

---

## Task 8: Sample loader

**Files:**
- Create: `src/sample-loader.js`
- Create: `src/__tests__/sample-loader.test.js`

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/sample-loader.test.js`:

```js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { loadSamples } = require('../sample-loader');
const { makeWav } = require('./helpers/wav-fixture');

describe('sample-loader', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egos-av-samples-'));
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('loads all wav files from a directory', async () => {
    fs.writeFileSync(path.join(dir, 'a.wav'), makeWav({ frames: 100 }));
    fs.writeFileSync(path.join(dir, 'b.wav'), makeWav({ frames: 50 }));
    const samples = await loadSamples(dir);
    expect(samples.size).toBe(2);
    expect(samples.has('a')).toBe(true);
    expect(samples.has('b')).toBe(true);
    expect(Buffer.isBuffer(samples.get('a').pcm)).toBe(true);
  });

  it('supports nested subdirectories with path-relative names', async () => {
    fs.mkdirSync(path.join(dir, 'sfx'));
    fs.writeFileSync(path.join(dir, 'sfx', 'door.wav'), makeWav({ frames: 10 }));
    const samples = await loadSamples(dir);
    expect(samples.has('sfx/door')).toBe(true);
  });

  it('ignores non-wav files', async () => {
    fs.writeFileSync(path.join(dir, 'readme.txt'), 'hello');
    fs.writeFileSync(path.join(dir, 'a.wav'), makeWav({ frames: 10 }));
    const samples = await loadSamples(dir);
    expect(samples.size).toBe(1);
  });

  it('skips malformed wavs and logs a warning', async () => {
    fs.writeFileSync(path.join(dir, 'broken.wav'), Buffer.from('not a wav'));
    fs.writeFileSync(path.join(dir, 'good.wav'), makeWav({ frames: 10 }));
    const warnings = [];
    const samples = await loadSamples(dir, { logger: { warn: (m) => warnings.push(m), info: () => {} } });
    expect(samples.has('good')).toBe(true);
    expect(samples.has('broken')).toBe(false);
    expect(warnings.some((w) => /broken/.test(w))).toBe(true);
  });

  it('returns empty map if directory does not exist', async () => {
    const samples = await loadSamples(path.join(dir, 'nope'));
    expect(samples.size).toBe(0);
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- sample-loader.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `src/sample-loader.js`:

```js
const fs = require('fs');
const path = require('path');
const { decodeWav } = require('./wav-decoder');

async function walk(dir) {
  const out = [];
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full)));
    else if (e.isFile() && full.toLowerCase().endsWith('.wav')) out.push(full);
  }
  return out;
}

async function loadSamples(dir, { logger = console, maxBytes = Infinity } = {}) {
  const map = new Map();
  const files = await walk(dir);
  for (const file of files) {
    try {
      const stat = await fs.promises.stat(file);
      if (stat.size > maxBytes) {
        logger.warn(`sample ${file} exceeds maxBytes (${stat.size} > ${maxBytes}) — skipping`);
        continue;
      }
      const buf = await fs.promises.readFile(file);
      const decoded = decodeWav(buf);
      const name = path.relative(dir, file).replace(/\\/g, '/').replace(/\.wav$/i, '');
      map.set(name, decoded);
      logger.info?.(`loaded sample ${name} (${decoded.pcm.length} bytes)`);
    } catch (err) {
      logger.warn(`failed to load sample ${file}: ${err.message}`);
    }
  }
  return map;
}

module.exports = { loadSamples };
```

- [ ] **Step 4: Run tests**

Run: `npm test -- sample-loader.test.js`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add src/sample-loader.js src/__tests__/sample-loader.test.js
git commit -m "feat: WAV sample loader (recursive, path-relative names)"
```

---

## Task 9: URL resolver (download + cache)

**Files:**
- Create: `src/url-resolver.js`
- Create: `src/__tests__/url-resolver.test.js`

**Scope:** Port the subset of the old `audio.js` cache/download logic that we still need: given a URL or file path plus an optional device token, return a local WAV file path. Caches by MD5 of the token-appended URL. Uses only `http`/`https` stdlib.

- [ ] **Step 1: Write failing tests (use a local http server fixture)**

Create `src/__tests__/url-resolver.test.js`:

```js
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { UrlResolver } = require('../url-resolver');
const { makeWav } = require('./helpers/wav-fixture');

describe('UrlResolver', () => {
  let server, port, wav, cacheDir;
  beforeAll((done) => {
    wav = makeWav({ frames: 20 });
    server = http.createServer((req, res) => {
      if (req.url.startsWith('/good')) { res.writeHead(200); res.end(wav); }
      else { res.writeHead(404); res.end(); }
    });
    server.listen(0, () => { port = server.address().port; done(); });
  });
  afterAll((done) => server.close(done));
  beforeEach(() => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urlcache-'));
  });
  afterEach(() => { fs.rmSync(cacheDir, { recursive: true, force: true }); });

  it('returns file:// and local paths as-is', async () => {
    const r = new UrlResolver({ cacheDir });
    const tmp = path.join(cacheDir, 'local.wav');
    fs.writeFileSync(tmp, wav);
    expect(await r.resolve(tmp)).toBe(tmp);
  });

  it('downloads and caches an http URL', async () => {
    const r = new UrlResolver({ cacheDir });
    const p = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
    expect(fs.existsSync(p)).toBe(true);
    expect(fs.readFileSync(p).length).toBe(wav.length);
  });

  it('returns cached path on second call', async () => {
    const r = new UrlResolver({ cacheDir });
    const p1 = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
    const p2 = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
    expect(p1).toBe(p2);
  });

  it('appends device token as query param', async () => {
    const r = new UrlResolver({ cacheDir, deviceToken: 'abc' });
    let seenUrl = null;
    server.removeAllListeners('request');
    server.on('request', (req, res) => { seenUrl = req.url; res.writeHead(200); res.end(wav); });
    await r.resolve(`http://127.0.0.1:${port}/good.wav`);
    expect(seenUrl).toContain('deviceToken=abc');
  });

  it('throws on 404', async () => {
    const r = new UrlResolver({ cacheDir });
    await expect(r.resolve(`http://127.0.0.1:${port}/missing.wav`)).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- url-resolver.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `src/url-resolver.js`:

```js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class UrlResolver {
  constructor({ cacheDir, deviceToken = null, logger = console } = {}) {
    this.cacheDir = cacheDir;
    this.deviceToken = deviceToken;
    this.logger = logger;
    fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  setDeviceToken(token) { this.deviceToken = token || null; }

  _signUrl(url) {
    if (!this.deviceToken) return url;
    try {
      const u = new URL(url);
      u.searchParams.set('deviceToken', this.deviceToken);
      return u.toString();
    } catch { return url; }
  }

  async resolve(source) {
    if (!source) throw new Error('url-resolver: empty source');
    if (!/^https?:\/\//i.test(source)) {
      const local = source.replace(/^file:\/\//, '');
      if (!fs.existsSync(local)) throw new Error(`local file not found: ${local}`);
      return local;
    }
    const effective = this._signUrl(source);
    const hash = crypto.createHash('md5').update(effective).digest('hex');
    const cached = path.join(this.cacheDir, `${hash}.wav`);
    if (fs.existsSync(cached)) return cached;
    await this._download(effective, cached);
    return cached;
  }

  _download(url, dest) {
    return new Promise((resolve, reject) => {
      const mod = url.startsWith('https') ? https : http;
      const req = mod.get(url, { timeout: 10000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(this._download(new URL(res.headers.location, url).toString(), dest));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        }
        const ws = fs.createWriteStream(dest);
        res.pipe(ws);
        ws.on('finish', () => ws.close(() => resolve()));
        ws.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(new Error('download timeout')); });
    });
  }
}

module.exports = { UrlResolver };
```

- [ ] **Step 4: Run tests**

Run: `npm test -- url-resolver.test.js`
Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add src/url-resolver.js src/__tests__/url-resolver.test.js
git commit -m "feat: URL resolver (download + MD5 cache + device token)"
```

---

## Task 10: MQTT handler (EGOS command translation)

**Files:**
- Create: `src/mqtt-handler.js`
- Create: `src/__tests__/mqtt-handler.test.js`

**Responsibilities:**
- Subscribe to `onOutputMessage('audio1')` on a MQTTClient.
- Subscribe to `onMessage('${clientId}/controller/token')` to update the `UrlResolver`.
- On every command: look up `trackId`, translate parameters (volume 0..100 → 0..1), resolve URL via `UrlResolver`, decide `SampleSource` (if samples map has a matching name) or `StreamSource` (else), `mixer.setTrack(slot, track)`.
- Commands without `trackId` (`stop`, `pause`, `resume`, `volume` global): apply to every slot.
- `setOutput`: calls `mixer.setOutputDevice('plughw:2,0')` if `hdmi`, else `'default'` (Waveshare). Ignores `trackId`.
- `remove` + `stop` behave identically at this layer (both call `clearTrack`).
- Publishes state via `publishDeviceStateMessage('audio1', ...)` on every mixer event + on a 1 s heartbeat.

- [ ] **Step 1: Write failing tests**

Create `src/__tests__/mqtt-handler.test.js`:

```js
const { MQTTHandler } = require('../mqtt-handler');

class FakeMqtt {
  constructor() { this.handlers = {}; this.topicHandlers = {}; this.statePublished = []; }
  onOutputMessage(id, h) { this.handlers[id] = h; }
  onMessage(t, h) { this.topicHandlers[t] = h; }
  publishDeviceStateMessage(id, s) { this.statePublished.push({ id, s }); }
  publishOutputErrorMessage() {}
  cleanup() {}
}

class FakeMixer {
  constructor() {
    this.ops = [];
    this.maxTracks = 11;
    this.state = { tracks: [], playing: false, paused: false, masterVolume: 1 };
    this.listeners = {};
    this.trackMap = new Map();
  }
  on(e, fn) { (this.listeners[e] ??= []).push(fn); }
  emit(e, v) { (this.listeners[e] || []).forEach((fn) => fn(v)); }
  setTrack(slot, t) { this.ops.push(['setTrack', slot, t]); this.trackMap.set(slot, t); }
  clearTrack(slot) { this.ops.push(['clearTrack', slot]); this.trackMap.delete(slot); }
  getTrack(slot) { return this.trackMap.get(slot) || null; }
  setMasterVolume(v) { this.ops.push(['setMasterVolume', v]); }
  setOutputDevice(d) { this.ops.push(['setOutputDevice', d]); }
  getState() { return this.state; }
}

class FakeResolver {
  constructor() { this.token = null; }
  setDeviceToken(t) { this.token = t; }
  async resolve(src) { return src; }
}

describe('MQTTHandler', () => {
  let mqtt, mixer, resolver, handler;
  beforeEach(() => {
    mqtt = new FakeMqtt();
    mixer = new FakeMixer();
    resolver = new FakeResolver();
    handler = new MQTTHandler({
      mqttClient: mqtt,
      mixer,
      resolver,
      samples: new Map(),
      clientId: 'av-0000',
      deviceId: 'audio1',
    });
    handler.start();
  });
  afterEach(() => handler.stop());

  const send = (command, parameters = {}) => mqtt.handlers.audio1({ command, parameters });

  it('play translates volume 0..100 → 0..1 and calls setTrack', async () => {
    await send('play', { url: '/tmp/fake.wav', volume: 50, trackId: 3, loop: false });
    await new Promise((r) => setImmediate(r));
    const op = mixer.ops.find((o) => o[0] === 'setTrack');
    expect(op).toBeDefined();
    expect(op[1]).toBe(3);
    expect(op[2].volume).toBeCloseTo(0.5);
  });

  it('stop with trackId calls clearTrack(slot)', () => {
    send('stop', { trackId: 2 });
    expect(mixer.ops).toContainEqual(['clearTrack', 2]);
  });

  it('stop without trackId clears all slots', () => {
    send('stop', {});
    const clears = mixer.ops.filter((o) => o[0] === 'clearTrack');
    expect(clears.length).toBeGreaterThan(0);
  });

  it('volume without trackId sets master volume', () => {
    send('volume', { volume: 80 });
    expect(mixer.ops).toContainEqual(['setMasterVolume', 0.8]);
  });

  it('setOutput maps hdmi → plughw:2,0 and speaker → default', () => {
    send('setOutput', { outputDevice: 'hdmi' });
    send('setOutput', { outputDevice: 'speaker' });
    expect(mixer.ops).toContainEqual(['setOutputDevice', 'plughw:2,0']);
    expect(mixer.ops).toContainEqual(['setOutputDevice', 'default']);
  });

  it('token message updates resolver', () => {
    mqtt.topicHandlers['av-0000/controller/token']({ token: 'abc' });
    expect(resolver.token).toBe('abc');
  });

  it('publishes state on mixer trackChange', () => {
    mixer.emit('trackChange', mixer.state);
    expect(mqtt.statePublished.length).toBeGreaterThan(0);
    expect(mqtt.statePublished[0].id).toBe('audio1');
  });
});
```

- [ ] **Step 2: Verify fail**

Run: `npm test -- mqtt-handler.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `src/mqtt-handler.js`:

```js
const { v4: uuidv4 } = require('uuid');
const { SampleSource } = require('./sample-source');
const { StreamSource } = require('./stream-source');

const HDMI_DEVICE = 'plughw:2,0';
const SPEAKER_DEVICE = 'default';

class MQTTHandler {
  constructor({ mqttClient, mixer, resolver, samples, clientId, deviceId = 'audio1', logger = console }) {
    this.mqtt = mqttClient;
    this.mixer = mixer;
    this.resolver = resolver;
    this.samples = samples || new Map();
    this.clientId = clientId;
    this.deviceId = deviceId;
    this.logger = logger;
    this.lastCommand = null;
    this.lastCommandTime = null;
    this._heartbeat = null;
  }

  start() {
    this.mqtt.onOutputMessage(this.deviceId, (msg) => this._handle(msg));
    this.mqtt.onMessage(`${this.clientId}/controller/token`, (msg) => {
      this.resolver.setDeviceToken(msg?.token || null);
      this.logger.info?.('controller token received');
    });
    this.mixer.on('trackChange', () => this._publishState());
    this._heartbeat = setInterval(() => this._publishState(), 1000);
    if (this._heartbeat.unref) this._heartbeat.unref();
    this._publishState();
  }

  stop() {
    if (this._heartbeat) { clearInterval(this._heartbeat); this._heartbeat = null; }
  }

  async _handle(msg) {
    const cmd = msg?.command;
    const p = msg?.parameters || {};
    this.lastCommand = cmd;
    this.lastCommandTime = Date.now();
    try {
      switch (cmd) {
        case 'play':   return await this._play(p);
        case 'stop':
        case 'remove': return this._stop(p);
        case 'pause':  return this._setPaused(p, true);
        case 'resume': return this._setPaused(p, false);
        case 'volume': return this._setVolume(p);
        case 'loop':   return this._setLoop(p);
        case 'setOutput': return this._setOutput(p);
        default: this.logger.warn(`unknown audio command: ${cmd}`);
      }
    } catch (err) {
      this.logger.error(`handler error on ${cmd}:`, err.message);
      this.mqtt.publishOutputErrorMessage?.(this.deviceId, { command: cmd, error: err.message });
    } finally {
      this._publishState();
    }
  }

  async _play(p) {
    if (!p.url) throw new Error('play: url required');
    const slot = this._resolveSlot(p.trackId);
    const volume = p.volume != null ? p.volume / 100 : 1.0;
    const balance = p.balance != null ? p.balance : 0.5;
    const loop = !!p.loop;
    const id = uuidv4();

    const sampleName = this._matchSampleName(p.url);
    let track;
    if (sampleName && this.samples.has(sampleName)) {
      const decoded = this.samples.get(sampleName);
      track = new SampleSource({ id, url: p.url, pcm: decoded.pcm, volume, balance, loop });
    } else {
      const filePath = await this.resolver.resolve(p.url);
      track = new StreamSource({ id, url: p.url, filePath, volume, balance, loop });
    }
    track.on('trackComplete', () => this.mixer.clearTrack(slot));
    track.on('error', (e) => this.logger.warn(`track error: ${e.error}`));
    this.mixer.setTrack(slot, track);
  }

  _matchSampleName(url) {
    const m = url.match(/([^/\\]+)\.wav$/i);
    if (!m) return null;
    return m[1];
  }

  _resolveSlot(trackId) {
    if (trackId == null) {
      for (let i = 0; i < this.mixer.maxTracks; i++) {
        if (!this.mixer.getTrack(i)) return i;
      }
      throw new Error('no free track slots');
    }
    const slot = parseInt(trackId, 10);
    if (isNaN(slot) || slot < 0) throw new Error(`invalid trackId ${trackId}`);
    return slot;
  }

  _stop(p) {
    if (p.trackId != null) {
      this.mixer.clearTrack(parseInt(p.trackId, 10));
    } else {
      for (let i = 0; i < this.mixer.maxTracks; i++) this.mixer.clearTrack(i);
    }
  }

  _setPaused(p, paused) {
    const apply = (slot) => {
      const t = this.mixer.getTrack(slot);
      if (t) t.paused = paused;
    };
    if (p.trackId != null) apply(parseInt(p.trackId, 10));
    else for (let i = 0; i < this.mixer.maxTracks; i++) apply(i);
  }

  _setVolume(p) {
    const v = (p.volume ?? 100) / 100;
    if (p.trackId != null) {
      const t = this.mixer.getTrack(parseInt(p.trackId, 10));
      if (t) t.volume = v;
    } else {
      this.mixer.setMasterVolume(v);
    }
  }

  _setLoop(p) {
    if (p.trackId == null) return;
    const t = this.mixer.getTrack(parseInt(p.trackId, 10));
    if (t) t.loop = !!p.loop;
  }

  _setOutput(p) {
    if (p.trackId != null) this.logger.warn('setOutput: trackId ignored (output is global)');
    const dev = p.outputDevice === 'hdmi' ? HDMI_DEVICE : SPEAKER_DEVICE;
    this.mixer.setOutputDevice(dev);
  }

  _publishState() {
    const s = this.mixer.getState();
    this.mqtt.publishDeviceStateMessage(this.deviceId, {
      playing: s.playing,
      paused: s.paused,
      volume: Math.round(s.masterVolume * 100),
      balance: 0.5,
      tracks: s.tracks.map((t) => ({
        id: t.id, url: t.url, trackId: t.slot,
        volume: Math.round(t.volume * 100),
        balance: t.balance, loop: t.loop, paused: t.paused,
      })),
      timestamp: Date.now(),
      lastCommand: this.lastCommand,
      lastCommandTime: this.lastCommandTime,
    });
  }
}

module.exports = { MQTTHandler };
```

- [ ] **Step 4: Run tests**

Run: `npm test -- mqtt-handler.test.js`
Expected: 7 passed.

- [ ] **Step 5: Commit**

```bash
git add src/mqtt-handler.js src/__tests__/mqtt-handler.test.js
git commit -m "feat: MQTT handler translates EGOS audio commands → mixer calls"
```

---

## Task 11: Entrypoint + lifecycle

**Files:**
- Create: `module-av.js` (replaces the existing one)

- [ ] **Step 1: Write the new entrypoint**

Create `module-av.js` (overwriting the old one):

```js
const path = require('path');
const os = require('os');
const { MQTTClient, logger } = require('egos-module-sdk');
const config = require('./src/config');
const { Mixer } = require('./src/mixer');
const { UrlResolver } = require('./src/url-resolver');
const { loadSamples } = require('./src/sample-loader');
const { MQTTHandler } = require('./src/mqtt-handler');

async function main() {
  logger.info(`egos-module-av starting (clientId=${config.clientId}, alsa=${config.alsaDevice})`);

  const samples = await loadSamples(config.samplesDir, { logger, maxBytes: config.maxSampleSizeBytes });
  logger.info(`loaded ${samples.size} preloaded samples from ${config.samplesDir}`);

  const resolver = new UrlResolver({
    cacheDir: path.join(os.tmpdir(), 'egos-av-cache'),
    logger,
  });

  const mixer = new Mixer({
    maxTracks: config.maxTracks,
    alsaDevice: config.alsaDevice,
    logger,
  });
  mixer.on('error', (e) => logger.error('mixer error:', e));

  const mqttClient = new MQTTClient({
    clientId: config.clientId,
    devices: [{ id: 'audio1', type: 'audio', name: 'Audio' }],
  });

  const handler = new MQTTHandler({
    mqttClient, mixer, resolver, samples,
    clientId: config.clientId, deviceId: 'audio1', logger,
  });

  mixer.start();
  handler.start();

  let shuttingDown = false;
  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`shutdown (${sig})`);
    try { handler.stop(); } catch {}
    try { mixer.stop(); } catch {}
    try { mqttClient.cleanup(); } catch {}
    setTimeout(() => process.exit(0), 200);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    logger.error('uncaughtException:', err);
    shutdown('uncaughtException');
  });
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
```

- [ ] **Step 2: Syntax check**

Run: `node --check module-av.js`
Expected: no output (success).

- [ ] **Step 3: Run full test suite**

Run: `npm test`
Expected: all existing tests still pass.

- [ ] **Step 4: Commit**

```bash
git add module-av.js
git commit -m "feat: new entrypoint wires config/mixer/mqtt/handler + graceful shutdown"
```

---

## Task 12: Remove obsolete files

**Files:**
- Delete: `components/output/audio.js`
- Delete: `components/output/video.js`
- Delete: `components/output/touchscreen.js`
- Delete: `components/output/` (if empty)
- Delete: `components/` (if empty)

- [ ] **Step 1: Delete old component files**

```bash
rm components/output/audio.js components/output/video.js components/output/touchscreen.js
rmdir components/output components
```

- [ ] **Step 2: Verify no references remain**

Run (via Grep tool): search for `components/output` across `src`, `module-av.js`, `package.json`
Expected: no matches.

- [ ] **Step 3: Run full test suite**

Run: `npm test`
Expected: all pass.

- [ ] **Step 4: Syntax check entrypoint**

Run: `node --check module-av.js`
Expected: success.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: remove old components/output directory"
```

---

## Task 13: Architecture doc

**Files:**
- Create: `docs/ARCHITECTURE.md`

- [ ] **Step 1: Write ARCHITECTURE.md**

Create `docs/ARCHITECTURE.md`:

````markdown
# EGOS Module AV — Architecture

## Data flow

```
                MQTT in
                   │
                   ▼
           ┌───────────────┐
           │  MQTTHandler  │  (translates EGOS commands → mixer calls)
           └───────┬───────┘
                   │
                   ▼
           ┌───────────────┐
           │     Mixer     │  11 track slots, mix loop @ 23 ms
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
        volume/balance gain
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
          WM8960 Audio HAT → speakers
```

## File responsibilities

| File | Role |
|---|---|
| `module-av.js` | Entrypoint; wires everything and handles shutdown signals. |
| `src/config.js` | Env-var config with defaults. |
| `src/constants.js` | Audio format constants. |
| `src/mixer.js` | Owns aplay, runs the mix loop, manages track slots. |
| `src/track.js` | Abstract Track base class. |
| `src/sample-source.js` | In-memory PCM playback (low latency). |
| `src/stream-source.js` | Disk-streamed WAV via ring buffer. |
| `src/ring-buffer.js` | Fixed-capacity circular byte buffer. |
| `src/wav-decoder.js` | Parses 16-bit PCM WAV headers. |
| `src/sample-loader.js` | Loads preloaded WAVs from samples dir at startup. |
| `src/url-resolver.js` | Downloads and caches http(s) WAV URLs with device-token signing. |
| `src/mqtt-handler.js` | EGOS command schema ↔ mixer translation. |
| `src/limiter.js` | Master-bus peak limiter. |

## Format contract

- **Sample rate:** 44100 Hz
- **Channels:** 2 (stereo)
- **Bit depth:** 16-bit signed little-endian (S16_LE)
- **Frame size:** 4 bytes
- **Buffer:** 1024 frames per mix cycle (~23.2 ms)
- **Input format:** WAV only. Game-sync pre-converts assets.

## Known limits

- **11 track slots** (matches EGOS `trackId 0..10`)
- **~20 MB per preloaded sample** (configurable via `MAX_SAMPLE_SIZE_BYTES`)
- **Single output device** (global). `setOutput` swaps between `default` (Waveshare) and `plughw:2,0` (HDMI) by respawning aplay.
- **No per-track output routing** (by design — would require two mix engines).

## Troubleshooting

| Symptom | Check |
|---|---|
| `aplay: command not found` | `sudo apt install alsa-utils` |
| No audio from speaker | `aplay -l` should list `wm8960soundcard`; `/etc/asound.conf` must match `configuration/asound.conf` |
| MCLK error in aplay stderr | Confirm dmix config in `/etc/asound.conf`; the WM8960 needs dmix to bypass missing MCLK |
| Distortion | Reduce per-track volumes or master volume; the limiter is a safety net, not a loudness maximizer |
| HDMI path broken | HDMI uses `plughw:2,0`; check `aplay -l` for actual HDMI card number and adjust `HDMI_DEVICE` in `src/mqtt-handler.js` if needed |
| `ENOENT` on startup for samples dir | Create `data/audio/` or set `SAMPLES_DIR` to an existing dir |
````

- [ ] **Step 2: Commit**

```bash
git add docs/ARCHITECTURE.md
git commit -m "docs: architecture overview for new audio mixer"
```

---

## Task 14: Pi integration test checklist (manual)

**Files:**
- Create: `docs/PI-INTEGRATION-TEST.md`

This task is about writing the **checklist** the human will run on the actual Pi. We do not automate Pi hardware testing in this plan.

- [ ] **Step 1: Write the checklist**

Create `docs/PI-INTEGRATION-TEST.md`:

````markdown
# Pi Zero 2W Integration Test Checklist

Run these manually on the Pi after deploying the `feature/rpi-waveshare-audio` branch.

## Pre-flight

- [ ] `aplay -l` shows `wm8960soundcard` as card 1
- [ ] `/etc/asound.conf` matches `configuration/asound.conf`
- [ ] `node --version` ≥ 20
- [ ] `npm install` succeeds in the module directory
- [ ] `alsa-utils` installed (`which aplay` returns a path)
- [ ] Drop a test WAV into `data/audio/test-tone.wav` (44.1k stereo 16-bit)

## Smoke

- [ ] `npm start` logs:
  - `egos-module-av starting ...`
  - `loaded N preloaded samples from ...`
  - aplay spawns without error
- [ ] `top` shows the node process using <15% CPU at idle

## MQTT commands

Send from an MQTT client (or via egos-cloud) to `av-0000/device/audio1/output`:

- [ ] `{"command":"play","parameters":{"url":"/home/pi/.../test-tone.wav","trackId":0,"volume":80}}` → audio plays from speaker
- [ ] `{"command":"volume","parameters":{"trackId":0,"volume":30}}` → volume drops in real time
- [ ] `{"command":"pause","parameters":{"trackId":0}}` → audio stops
- [ ] `{"command":"resume","parameters":{"trackId":0}}` → audio resumes
- [ ] `{"command":"stop","parameters":{"trackId":0}}` → audio stops permanently
- [ ] Two plays on trackId 0 and 1 simultaneously → both audible, mixed
- [ ] `{"command":"loop","parameters":{"trackId":0,"loop":true}}` → track restarts on end
- [ ] `{"command":"setOutput","parameters":{"outputDevice":"hdmi"}}` → next play comes out HDMI (if HDMI wired)
- [ ] `{"command":"stop","parameters":{}}` → all tracks stop

## Resilience

- [ ] `pkill aplay` → logs "aplay exited" and auto-respawns within 1 s; next `play` command still works
- [ ] `SIGTERM` on the node process → clean shutdown, no orphaned aplay, exit code 0
- [ ] Play a missing file → error logged, no crash, MQTT error published

## State publishing

- [ ] Subscribe to `av-0000/device/audio1/state` — heartbeat arrives every 1 s with current tracks array
- [ ] After each command the state update reflects the new mixer state within ~50 ms
````

- [ ] **Step 2: Commit**

```bash
git add docs/PI-INTEGRATION-TEST.md
git commit -m "docs: Pi integration test checklist"
```

- [ ] **Step 3: Final sanity run**

Run: `npm test`
Expected: all tests pass.

Run: `node --check module-av.js`
Expected: success.

Run: `git log --oneline main..HEAD`
Expected: 15 commits (scaffolding + 14 feature tasks).

---

## Acceptance

- `npm test` → all pass, no skipped tests.
- `git log` shows bite-sized commits matching the task boundaries.
- Manual Pi checklist in `docs/PI-INTEGRATION-TEST.md` is ready for the human to run.
- No ffmpeg anywhere in the repo — `grep -rn ffmpeg src module-av.js` returns nothing.
- No HTTP/Express anywhere — `grep -rn express src` returns nothing.
- `components/` directory is gone.
- `configuration/asound.conf` and `Waveshare-HAT-Audio-Setup.md` are untouched.
