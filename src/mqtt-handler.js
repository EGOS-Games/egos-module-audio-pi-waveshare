const { v4: uuidv4 } = require('uuid');
const { SampleSource } = require('./sample-source');
const { StreamSource } = require('./stream-source');

function formatError(err) {
    if (err == null) return 'null';
    if (err instanceof Error) {
        const parts = [];
        if (err.name && err.name !== 'Error') parts.push(err.name);
        parts.push(err.message || '(no message)');
        if (err.code) parts.push(`code=${err.code}`);
        if (err.stack) parts.push(`\n${err.stack}`);
        return parts.join(' ');
    }
    try { return typeof err === 'string' ? err : JSON.stringify(err); }
    catch { return String(err); }
}

function safeJson(v) {
    try { return JSON.stringify(v); } catch { return String(v); }
}

const HDMI_DEVICE = 'plughw:2,0';
const SPEAKER_DEVICE = 'default';

/**
 * The bus value for an output (egos-cloud#1612, Kevin 2026-12-07): 0 Speaker,
 * 1 HDMI, as the engine's audioOutputDevice reads it: 0/1, '0'/'1' and the
 * names 'speaker'/'hdmi', in any case and trimmed. Anything else, or nothing,
 * is undefined: play and setOutput then leave the output alone.
 */
function readOutputDevice(value) {
    if (value === 0 || value === 1) return value;
    if (typeof value !== 'string') return undefined;
    const key = value.trim().toLowerCase();
    if (key === '0' || key === 'speaker') return 0;
    if (key === '1' || key === 'hdmi') return 1;
    return undefined;
}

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
        this.lastError = null;
        this.lastErrorTime = null;
        this._heartbeat = null;
        // The output the mixer starts on, as its bus code (egos-cloud#1612)
        this.outputDevice = mixer && mixer.alsaDevice === HDMI_DEVICE ? 1 : 0;
    }

    start() {
        this.mqtt.onOutputMessage(this.deviceId, (msg) => this._handle(msg));
        this.mqtt.onMessage(`${this.clientId}/controller/token`, (msg) => {
            this.resolver.setDeviceToken(msg?.token || null);
            if (this.logger.info) this.logger.info('controller token received');
        });
        this.mixer.on('trackChange', () => this._publishState());
        // 4 Hz heartbeat — fast enough for a smooth progress bar in the studio
        // UI without flooding the bus. State payload is ~300 bytes per slot.
        this._heartbeat = setInterval(() => this._publishState(), 250);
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
        this.logger.info(`handler received ${cmd} params=${safeJson(p)}`);
        try {
            switch (cmd) {
                case 'play':      await this._play(p); break;
                case 'stop':
                case 'remove':    this._stop(p); break;
                case 'pause':     this._setPaused(p, true); break;
                case 'resume':    this._setPaused(p, false); break;
                case 'volume':    this._setVolume(p); break;
                case 'loop':      this._setLoop(p); break;
                case 'setOutput': this._setOutput(p); break;
                default:
                    this.logger.warn(`unknown audio command: ${cmd}`);
                    return;
            }
            // Successful command — clear any prior error so studio UI reflects current state.
            this.lastError = null;
            this.lastErrorTime = null;
        } catch (err) {
            const detail = formatError(err);
            this.logger.error(`handler error on ${cmd}: ${detail}`);
            this.lastError = `${cmd}: ${err && err.message ? err.message : detail}`;
            this.lastErrorTime = Date.now();
            if (this.mqtt.publishOutputErrorMessage) {
                this.mqtt.publishOutputErrorMessage(this.deviceId, { command: cmd, error: detail });
            }
        } finally {
            this._publishState();
        }
    }

    async _play(p) {
        this.logger.info(`_play: enter url=${p && p.url} trackId=${p && p.trackId} volume=${p && p.volume} balance=${p && p.balance} loop=${p && p.loop}`);
        if (!p.url) throw new Error('play: url required');
        // A play may choose the device's output (egos-cloud#1612). None, or one
        // that can't be read (the Studio sends ''), leaves it as it is.
        const output = readOutputDevice(p.outputDevice);
        if (output !== undefined) this._applyOutputDevice(output);
        const slot = this._resolveSlot(p.trackId);
        this.logger.info(`_play: resolved slot=${slot}`);
        const volume = p.volume != null ? p.volume / 100 : 1.0;
        const balance = p.balance != null ? p.balance : 0.5;
        const loop = !!p.loop;
        const id = uuidv4();

        const sampleName = this._matchSampleName(p.url);
        this.logger.info(`_play: sampleName=${sampleName} preloadedMatch=${!!(sampleName && this.samples.has(sampleName))}`);
        let track;
        if (sampleName && this.samples.has(sampleName)) {
            const decoded = this.samples.get(sampleName);
            track = new SampleSource({ id, url: p.url, pcm: decoded.pcm, volume, balance, loop });
            this.logger.info(`_play: SampleSource created id=${id}`);
        } else {
            this.logger.info(`_play: resolving url via UrlResolver...`);
            let filePath;
            try {
                filePath = await this.resolver.resolve(p.url);
            } catch (e) {
                throw new Error(`resolver.resolve failed: ${formatError(e)}`);
            }
            this.logger.info(`_play: resolved filePath=${filePath}`);
            try {
                track = new StreamSource({ id, url: p.url, filePath, volume, balance, loop });
            } catch (e) {
                throw new Error(`new StreamSource failed: ${formatError(e)}`);
            }
            const durSec = track.totalFrames > 0 ? (track.totalFrames / 44100).toFixed(2) : 'unknown';
            this.logger.info(`_play: StreamSource created id=${id} fileSize=${track.fileSize} totalFrames=${track.totalFrames} duration=${durSec}s`);
        }
        track.on('trackComplete', () => {
            const pos = (track.framesPlayed / 44100).toFixed(2);
            this.logger.info(`trackComplete slot=${slot} id=${track.id} playedSec=${pos}`);
            this.mixer.clearTrack(slot);
        });
        track.on('error', (e) => this.logger.warn(`track error: ${formatError(e && e.error ? e.error : e)}`));
        try {
            this.mixer.setTrack(slot, track);
        } catch (e) {
            throw new Error(`mixer.setTrack failed: ${formatError(e)}`);
        }
        this.logger.info(`_play: mixer.setTrack done slot=${slot}`);
    }

    // Match a URL against loaded samples. Samples are keyed by path relative to
    // samplesDir without extension (e.g. "sfx/door"). We check whether the URL's
    // path ends with "<key>.wav", so both flat names ("door.wav") and nested names
    // ("/some/host/sfx/door.wav") match their loader key.
    _matchSampleName(url) {
        if (!url || typeof url !== 'string') return null;
        const lowered = url.toLowerCase();
        for (const key of this.samples.keys()) {
            const suffix = `${key.toLowerCase()}.wav`;
            if (lowered.endsWith(suffix)) {
                // Must be preceded by a separator or be the whole path
                const idx = lowered.length - suffix.length;
                if (idx === 0 || lowered[idx - 1] === '/' || lowered[idx - 1] === '\\') {
                    return key;
                }
            }
        }
        return null;
    }

    _resolveSlot(trackId) {
        if (trackId == null) {
            for (let i = 0; i < this.mixer.maxTracks; i++) {
                if (!this.mixer.getTrack(i)) return i;
            }
            throw new Error('no free track slots');
        }
        const slot = parseInt(trackId, 10);
        if (isNaN(slot) || slot < 0 || slot >= this.mixer.maxTracks) {
            throw new Error(`invalid trackId ${trackId}: must be 0..${this.mixer.maxTracks - 1}`);
        }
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
        // One that can't be read, or none, leaves the output alone, as the
        // engine predicts nothing for it.
        const output = readOutputDevice(p.outputDevice);
        if (output !== undefined) this._applyOutputDevice(output);
    }

    /** One output for the device (option A): switch it to `code` (0/1), and remember it for the state. */
    _applyOutputDevice(code) {
        this.outputDevice = code === 1 ? 1 : 0;
        this.mixer.setOutputDevice(this.outputDevice === 1 ? HDMI_DEVICE : SPEAKER_DEVICE);
    }

    _publishState() {
        const s = this.mixer.getState();
        this.mqtt.publishDeviceStateMessage(this.deviceId, {
            playing: s.playing,
            paused: s.paused,
            volume: Math.round(s.masterVolume * 100),
            balance: 0.5,
            // The device's output, 0 Speaker or 1 HDMI (egos-cloud#1612)
            outputDevice: this.outputDevice,
            tracks: s.tracks.map((t) => ({
                id: t.id, url: t.url, trackId: t.slot,
                volume: Math.round(t.volume * 100),
                balance: t.balance, loop: t.loop, paused: t.paused,
                position: t.position,
                duration: t.duration,
            })),
            timestamp: Date.now(),
            lastCommand: this.lastCommand,
            lastCommandTime: this.lastCommandTime,
            lastError: this.lastError,
            lastErrorTime: this.lastErrorTime,
        });
    }
}

module.exports = { MQTTHandler };
