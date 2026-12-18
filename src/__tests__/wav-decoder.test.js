const { decodeWav } = require('../wav-decoder');
const { makeWav } = require('./helpers/wav-fixture');

describe('wav-decoder', () => {
    it('decodes a valid stereo 44.1k 16-bit WAV', () => {
        const wav = makeWav({ frames: 100 });
        const result = decodeWav(wav);
        expect(result.sampleRate).toBe(44100);
        expect(result.channels).toBe(2);
        expect(result.bitsPerSample).toBe(16);
        expect(result.pcm.length).toBe(100 * 2 * 2);
    });

    it('upconverts mono to stereo by duplication', () => {
        const wav = makeWav({ channels: 1, frames: 50 });
        const result = decodeWav(wav);
        expect(result.channels).toBe(2);
        expect(result.pcm.length).toBe(50 * 2 * 2);
        expect(result.pcm.readInt16LE(0)).toBe(result.pcm.readInt16LE(2));
    });

    it('rejects non-RIFF input', () => {
        const junk = Buffer.alloc(44, 0xff);
        expect(() => decodeWav(junk)).toThrow(/RIFF/);
    });

    it('rejects non-PCM format code', () => {
        const wav = makeWav();
        wav.writeUInt16LE(3, 20);
        expect(() => decodeWav(wav)).toThrow(/PCM/);
    });

    it('rejects unsupported sample rate', () => {
        const wav = makeWav({ sampleRate: 48000 });
        expect(() => decodeWav(wav)).toThrow(/44100/);
    });

    it('rejects unsupported bit depth', () => {
        const wav = makeWav({ bitsPerSample: 24 });
        expect(() => decodeWav(wav)).toThrow(/16-bit/);
    });

    it('rejects truncated data', () => {
        const wav = makeWav();
        expect(() => decodeWav(wav.subarray(0, 40))).toThrow(/truncat/i);
    });
});
