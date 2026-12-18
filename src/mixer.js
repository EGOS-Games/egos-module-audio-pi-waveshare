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
        // Diagnostic counters — how many tick iterations have actually written
        // audio to the sink since last report. Logged once per second so we
        // can see at a glance whether the mix loop is alive and productive.
        this._ticksSinceLog = 0;
        this._bytesWrittenSinceLog = 0;
        this._ticksSkippedSinceLog = 0;
        this._statsTimer = null;
    }

    start() {
        if (this.running) return;
        if (!this.sink) {
            this._spawnAplay();
        }
        this.timer = setInterval(() => this._tick(), BUFFER_INTERVAL_MS);
        if (this.timer && this.timer.unref) this.timer.unref();
        this._statsTimer = setInterval(() => this._logStats(), 1000);
        if (this._statsTimer && this._statsTimer.unref) this._statsTimer.unref();
        this.running = true;
        this.logger.info(`mixer started device=${this.alsaDevice}`);
    }

    stop() {
        if (!this.running) return;
        this.running = false;
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        if (this._statsTimer) { clearInterval(this._statsTimer); this._statsTimer = null; }
        for (let i = 0; i < this.slots.length; i++) this.clearTrack(i);
        if (this.aplayProc) {
            try { this.aplayProc.stdin.end(); } catch {}
            try { this.aplayProc.kill(); } catch {}
            this.aplayProc = null;
        }
    }

    _logStats() {
        const active = this.slots.filter((s) => s && !s.stopped).length;
        if (active === 0 && this._ticksSinceLog === 0 && this._ticksSkippedSinceLog === 0) return;
        this.logger.info(
            `mixer stats: active=${active} ticks=${this._ticksSinceLog} skipped=${this._ticksSkippedSinceLog} bytesOut=${this._bytesWrittenSinceLog} aplay=${this.aplayProc ? 'up' : 'DOWN'} sink=${this.sink ? 'ok' : 'null'} canWrite=${this._canWrite}`
        );
        this._ticksSinceLog = 0;
        this._bytesWrittenSinceLog = 0;
        this._ticksSkippedSinceLog = 0;
    }

    _spawnAplay() {
        const args = ['-q', '-D', this.alsaDevice, '-f', 'S16_LE', '-r', String(SAMPLE_RATE), '-c', String(CHANNELS), '-t', 'raw'];
        this.logger.info(`spawning aplay: aplay ${args.join(' ')}`);
        const proc = spawn('aplay', args, { stdio: ['pipe', 'ignore', 'pipe'] });
        proc.on('error', (err) => {
            this.logger.error(`aplay spawn error: ${err && err.message ? err.message : err}`);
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
        if (!this._canWrite) { this._ticksSkippedSinceLog++; return; }
        if (!this.sink) { this._ticksSkippedSinceLog++; return; } // sink is gone (aplay died, respawn pending)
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
        this._ticksSinceLog++;
        this._bytesWrittenSinceLog += out.length;
    }
}

module.exports = { Mixer };
