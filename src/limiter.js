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
