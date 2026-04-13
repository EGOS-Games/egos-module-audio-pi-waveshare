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
        // Total frames = (file size - WAV header) / bytes-per-frame. Only valid
        // for canonical 44.1k/16/stereo WAV (the contract for this module).
        this.fileSize = 0;
        try {
            this.fileSize = fs.statSync(this.filePath).size;
            const dataBytes = Math.max(0, this.fileSize - WAV_HEADER_BYTES);
            this.totalFrames = Math.floor(dataBytes / BYTES_PER_FRAME);
        } catch (e) {
            this.totalFrames = 0;
        }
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
            if (this.stopped) return;
            if (this.listenerCount('error') > 0) {
                this.emit('error', { id: this.id, error: err.message, slot: this.slot });
            }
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
            this.framesPlayed += nFrames;
            return out;
        }
        const out = Buffer.alloc(need);
        let realBytes = 0;
        if (this.ring.available > 0) {
            const avail = this.ring.available;
            const partial = this.ring.read(avail);
            if (partial) {
                partial.copy(out, 0);
                realBytes = partial.length;
            }
        }
        this._drain();
        this.framesPlayed += Math.floor(realBytes / BYTES_PER_FRAME);
        if (this.eof && this.ring.available === 0) {
            if (this.loop) {
                this._openStream();
                this.framesPlayed = 0;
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
