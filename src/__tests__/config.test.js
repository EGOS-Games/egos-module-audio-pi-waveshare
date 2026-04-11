describe('config', () => {
    const ORIG_ENV = process.env;
    beforeEach(() => { jest.resetModules(); process.env = { ...ORIG_ENV }; });
    afterAll(() => { process.env = ORIG_ENV; });

    it('returns defaults when env vars are absent', () => {
        delete process.env.ALSA_DEVICE;
        delete process.env.MAX_TRACKS;
        delete process.env.SAMPLES_DIR;
        delete process.env.CLIENT_ID;
        const config = require('../config');
        expect(config.alsaDevice).toBe('default');
        expect(config.maxTracks).toBe(11);
        expect(config.samplesDir).toMatch(/data[\\/]audio$/);
        // clientId is derived from the host MAC when CLIENT_ID is unset; on non-Pi
        // dev boxes the /sys/class/net lookup fails and it falls back to audio-0000.
        // On a Pi it'll be audio-<6 hex chars>. Both are valid.
        expect(config.clientId).toMatch(/^audio-[0-9a-f]{4,6}$/);
        expect(config.bufferFrames).toBe(1024);
    });

    it('reads overrides from env', () => {
        process.env.ALSA_DEVICE = 'plughw:1,0';
        process.env.MAX_TRACKS = '8';
        process.env.CLIENT_ID = 'audio-test';
        const config = require('../config');
        expect(config.alsaDevice).toBe('plughw:1,0');
        expect(config.maxTracks).toBe(8);
        expect(config.clientId).toBe('audio-test');
    });

    it('is frozen', () => {
        'use strict';
        const config = require('../config');
        expect(() => { config.alsaDevice = 'x'; }).toThrow();
    });
});
