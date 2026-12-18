const fs = require('fs');
const path = require('path');
const os = require('os');
const { loadSamples } = require('../sample-loader');
const { makeWav } = require('./helpers/wav-fixture');

describe('sample-loader', () => {
    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egos-av-samples-'));
    });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

    it('loads all wav files from a directory', async () => {
        fs.writeFileSync(path.join(dir, 'a.wav'), makeWav({ frames: 100 }));
        fs.writeFileSync(path.join(dir, 'b.wav'), makeWav({ frames: 50 }));
        const samples = await loadSamples(dir);
        expect(samples.size).toBe(2);
        expect(samples.has('a')).toBe(true);
        expect(samples.has('b')).toBe(true);
        expect(Buffer.isBuffer(samples.get('a').pcm)).toBe(true);
    });

    it('supports nested subdirectories with path-relative names', async () => {
        fs.mkdirSync(path.join(dir, 'sfx'));
        fs.writeFileSync(path.join(dir, 'sfx', 'door.wav'), makeWav({ frames: 10 }));
        const samples = await loadSamples(dir);
        expect(samples.has('sfx/door')).toBe(true);
    });

    it('ignores non-wav files', async () => {
        fs.writeFileSync(path.join(dir, 'readme.txt'), 'hello');
        fs.writeFileSync(path.join(dir, 'a.wav'), makeWav({ frames: 10 }));
        const samples = await loadSamples(dir);
        expect(samples.size).toBe(1);
    });

    it('skips malformed wavs and logs a warning', async () => {
        fs.writeFileSync(path.join(dir, 'broken.wav'), Buffer.from('not a wav'));
        fs.writeFileSync(path.join(dir, 'good.wav'), makeWav({ frames: 10 }));
        const warnings = [];
        const samples = await loadSamples(dir, { logger: { warn: (m) => warnings.push(m), info: () => {} } });
        expect(samples.has('good')).toBe(true);
        expect(samples.has('broken')).toBe(false);
        expect(warnings.some((w) => /broken/.test(w))).toBe(true);
    });

    it('returns empty map if directory does not exist', async () => {
        const samples = await loadSamples(path.join(dir, 'nope'));
        expect(samples.size).toBe(0);
    });
});
