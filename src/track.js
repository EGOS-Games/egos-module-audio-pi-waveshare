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
        // Subclasses set totalFrames once they know the source length, and
        // increment framesPlayed in readFrames whenever they advance through
        // real audio data (not silence/pause/stop). On loop restart, reset
        // framesPlayed to 0 so position reflects the current iteration.
        this.framesPlayed = 0;
        this.totalFrames = 0;
    }
    readFrames(_nFrames) { throw new Error('not implemented'); }
    stop() {
        if (this.stopped) return;
        this.stopped = true;
        this.emit('stop', { id: this.id, url: this.url, slot: this.slot });
    }
    silence(nFrames) { return Buffer.alloc(nFrames * BYTES_PER_FRAME); }
}

module.exports = { Track };
