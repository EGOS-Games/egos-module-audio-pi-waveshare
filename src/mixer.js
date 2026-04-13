const EventEmitter = require('events');
const { spawn } = require('child_process');
const { Limiter } = require('./limiter');
const {
    BUFFER_FRAMES, BUFFER_INTERVAL_MS, BYTES_PER_FRAME, CHANNELS, SAMPLE_RATE,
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
            // Ignore exits caused by an in-progress setOutputDevice swap; that path
            // spawns the replacement itself.
            if (this._swapping) return;
            if (this.aplayProc === proc) this.aplayProc = null;
            if (this.sink === proc.stdin) this.sink = null;
            if (this.running) {
                setTimeout(() => { if (this.running && !this.aplayProc) this._spawnAplay(); }, 500);
            }
        });
        if (proc.stderr) proc.stderr.on('data', (d) => this.logger.warn(`aplay: ${d.toString().trim()}`));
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
            // Block the mix loop writing to the dying stdin while we swap.
            this._swapping = true;
            const old = this.aplayProc;
            this.aplayProc = null;
            this.sink = null;
            try { old.stdin.end(); } catch {}
            try { old.kill(); } catch {}
            this._spawnAplay();
            this._swapping = false;
        }
    }

    getState() {
        const tracks = [];
        for (let i = 0; i < this.slots.length; i++) {
            const t = this.slots[i];
            if (!t) continue;
            tracks.push({
                slot: i,
                id: t.id,
                url: t.url,
                volume: t.volume,
                balance: t.balance,
                loop: t.loop,
                paused: t.paused,
                position: t.totalFrames > 0 ? t.framesPlayed / SAMPLE_RATE : 0,
                duration: t.totalFrames > 0 ? t.totalFrames / SAMPLE_RATE : 0,
            });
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
        if (!this.sink) return; // sink is gone (aplay died, respawn pending)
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
