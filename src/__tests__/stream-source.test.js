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
        }, 100);
    });

    it('returns silence when buffer not yet primed', () => {
        const src = new StreamSource({ id: 't1', filePath: tmpFile });
        const out = src.readFrames(4);
        expect(out.equals(Buffer.alloc(4 * BYTES_PER_FRAME))).toBe(true);
        src.stop();
    });

    it('emits trackComplete after stream drain when loop=false', (done) => {
        const src = new StreamSource({ id: 't1', filePath: tmpFile, loop: false });
        const pump = setInterval(() => { src.readFrames(32); }, 5);
        const bailout = setTimeout(() => { clearInterval(pump); src.stop(); done(new Error('no trackComplete')); }, 2000);
        src.on('trackComplete', () => {
            clearInterval(pump);
            clearTimeout(bailout);
            src.stop();
            done();
        });
    });
});
