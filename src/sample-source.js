const { Track } = require('./track');
const { BYTES_PER_FRAME } = require('./constants');

class SampleSource extends Track {
    constructor(opts) {
        super(opts);
        this.pcm = opts.pcm;
        this.offset = 0;
        this.completed = false;
        this.totalFrames = Math.floor(this.pcm.length / BYTES_PER_FRAME);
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
                    this.framesPlayed = 0;
                } else {
                    this.completed = true;
                    this.emit('trackComplete', { id: this.id, url: this.url, slot: this.slot });
                    break;
                }
            }
        }
        this.framesPlayed += Math.floor(written / BYTES_PER_FRAME);
        return out;
    }
}

module.exports = { SampleSource };
