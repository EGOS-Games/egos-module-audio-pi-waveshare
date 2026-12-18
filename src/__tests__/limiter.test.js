const { Limiter } = require('../limiter');

describe('Limiter', () => {
    it('passes samples through unchanged when below threshold', () => {
        const lim = new Limiter();
        const acc = new Int32Array([100, -200, 300, -400]);
        const out = lim.process(acc, 2);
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
        // ~140ms of silence at 44.1kHz = ~6200 samples; iterate generously
        for (let i = 0; i < 2000; i++) lim.process(new Int32Array(4), 2);
        expect(lim.gain).toBeGreaterThan(0.99);
    });
});
