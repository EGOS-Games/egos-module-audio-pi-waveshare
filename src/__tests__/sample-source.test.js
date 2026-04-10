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
