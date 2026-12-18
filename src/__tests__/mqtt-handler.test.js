const { MQTTHandler } = require('../mqtt-handler');

class FakeMqtt {
    constructor() { this.handlers = {}; this.topicHandlers = {}; this.statePublished = []; }
    onOutputMessage(id, h) { this.handlers[id] = h; }
    onMessage(t, h) { this.topicHandlers[t] = h; }
    publishDeviceStateMessage(id, s) { this.statePublished.push({ id, s }); }
    publishOutputErrorMessage() {}
    cleanup() {}
}

class FakeMixer {
    constructor() {
        this.ops = [];
        this.maxTracks = 11;
        this.state = { tracks: [], playing: false, paused: false, masterVolume: 1 };
        this.listeners = {};
        this.trackMap = new Map();
    }
    on(e, fn) { (this.listeners[e] ??= []).push(fn); }
    emit(e, v) { (this.listeners[e] || []).forEach((fn) => fn(v)); }
    setTrack(slot, t) { this.ops.push(['setTrack', slot, t]); this.trackMap.set(slot, t); }
    clearTrack(slot) { this.ops.push(['clearTrack', slot]); this.trackMap.delete(slot); }
    getTrack(slot) { return this.trackMap.get(slot) || null; }
    setMasterVolume(v) { this.ops.push(['setMasterVolume', v]); }
    setOutputDevice(d) { this.ops.push(['setOutputDevice', d]); }
    getState() { return this.state; }
}

class FakeResolver {
    constructor() { this.token = null; }
    setDeviceToken(t) { this.token = t; }
    async resolve(src) { return src; }
}

describe('MQTTHandler', () => {
    let mqtt, mixer, resolver, handler;
    beforeEach(() => {
        mqtt = new FakeMqtt();
        mixer = new FakeMixer();
        resolver = new FakeResolver();
        handler = new MQTTHandler({
            mqttClient: mqtt,
            mixer,
            resolver,
            samples: new Map(),
            clientId: 'audio-0000',
            deviceId: 'audio1',
        });
        handler.start();
    });
    afterEach(() => handler.stop());

    const send = (command, parameters = {}) => mqtt.handlers.audio1({ command, parameters });

    it('play translates volume 0..100 to 0..1 and calls setTrack', async () => {
        await send('play', { url: '/tmp/fake.wav', volume: 50, trackId: 3, loop: false });
        await new Promise((r) => setImmediate(r));
        const op = mixer.ops.find((o) => o[0] === 'setTrack');
        expect(op).toBeDefined();
        expect(op[1]).toBe(3);
        expect(op[2].volume).toBeCloseTo(0.5);
    });

    it('stop with trackId calls clearTrack(slot)', () => {
        send('stop', { trackId: 2 });
        expect(mixer.ops).toContainEqual(['clearTrack', 2]);
    });

    it('stop without trackId clears all slots', () => {
        send('stop', {});
        const clears = mixer.ops.filter((o) => o[0] === 'clearTrack');
        expect(clears.length).toBeGreaterThan(0);
    });

    it('volume without trackId sets master volume', () => {
        send('volume', { volume: 80 });
        expect(mixer.ops).toContainEqual(['setMasterVolume', 0.8]);
    });

    it('setOutput maps hdmi to plughw:2,0 and speaker to default', () => {
        send('setOutput', { outputDevice: 'hdmi' });
        send('setOutput', { outputDevice: 'speaker' });
        expect(mixer.ops).toContainEqual(['setOutputDevice', 'plughw:2,0']);
        expect(mixer.ops).toContainEqual(['setOutputDevice', 'default']);
    });

    // egos-cloud#1612 (Kevin, 2026-12-07): the bus value is outputDevice 0
    // (Speaker) or 1 (HDMI); 'speaker'/'hdmi' still work, so today's
    // controller keeps working. One output for the device (option A).
    const lastState = () => mqtt.statePublished[mqtt.statePublished.length - 1].s;

    it.each([
        [1, 'plughw:2,0', 1], ['1', 'plughw:2,0', 1], ['hdmi', 'plughw:2,0', 1],
        [0, 'default', 0], ['0', 'default', 0], ['speaker', 'default', 0],
    ])('setOutput %p goes to %s and reports outputDevice %i', (value, alsa, code) => {
        send('setOutput', { outputDevice: value });
        expect(mixer.ops[mixer.ops.length - 1]).toEqual(['setOutputDevice', alsa]);
        expect(lastState().outputDevice).toBe(code);
    });

    // As the engine predicts nothing for it: a setOutput with no readable
    // outputDevice leaves the output alone (lead, 2026-12-07).
    it.each([[{}], [{ outputDevice: '' }], [{ outputDevice: 'usb' }], [{ outputDevice: null }]])(
        'setOutput %j leaves the output alone', (params) => {
            send('setOutput', { outputDevice: 1 });
            const before = mixer.ops.filter((o) => o[0] === 'setOutputDevice').length;
            send('setOutput', params);
            expect(mixer.ops.filter((o) => o[0] === 'setOutputDevice').length).toBe(before);
            expect(lastState().outputDevice).toBe(1);
        });

    it('play with outputDevice switches the device output before the track starts', async () => {
        await send('play', { url: '/tmp/fake.wav', trackId: 1, outputDevice: 1 });
        await new Promise((r) => setImmediate(r));
        const outAt = mixer.ops.findIndex((o) => o[0] === 'setOutputDevice' && o[1] === 'plughw:2,0');
        const trackAt = mixer.ops.findIndex((o) => o[0] === 'setTrack');
        expect(outAt).toBeGreaterThanOrEqual(0);
        expect(trackAt).toBeGreaterThan(outAt);
        expect(lastState().outputDevice).toBe(1);
    });

    it('play without outputDevice leaves the output alone', async () => {
        send('setOutput', { outputDevice: 'hdmi' });
        const before = mixer.ops.filter((o) => o[0] === 'setOutputDevice').length;
        await send('play', { url: '/tmp/fake.wav', trackId: 2 });
        await new Promise((r) => setImmediate(r));
        expect(mixer.ops.filter((o) => o[0] === 'setOutputDevice').length).toBe(before);
        expect(lastState().outputDevice).toBe(1);
    });

    // Matches the engine's audioOutputDevice and the virtual controller: names
    // in any case, trimmed; on play, an unreadable value (the Studio's '')
    // leaves the output alone.
    it.each([
        ['HDMI', 'plughw:2,0', 1], [' hdmi ', 'plughw:2,0', 1], [' 1 ', 'plughw:2,0', 1],
        ['Speaker', 'default', 0], [' SPEAKER ', 'default', 0],
    ])('setOutput %s (any case, trimmed) goes to %s', (value, alsa, code) => {
        send('setOutput', { outputDevice: value });
        expect(mixer.ops[mixer.ops.length - 1]).toEqual(['setOutputDevice', alsa]);
        expect(lastState().outputDevice).toBe(code);
    });

    it.each(['', '  ', 'usb', null])('play with outputDevice %p leaves the output alone', async (value) => {
        send('setOutput', { outputDevice: 'hdmi' });
        const before = mixer.ops.filter((o) => o[0] === 'setOutputDevice').length;
        await send('play', { url: '/tmp/fake.wav', trackId: 4, outputDevice: value });
        await new Promise((r) => setImmediate(r));
        expect(mixer.ops.filter((o) => o[0] === 'setOutputDevice').length).toBe(before);
        expect(lastState().outputDevice).toBe(1);
    });

    it('play with " HDMI " switches to HDMI', async () => {
        await send('play', { url: '/tmp/fake.wav', trackId: 5, outputDevice: ' HDMI ' });
        await new Promise((r) => setImmediate(r));
        expect(mixer.ops).toContainEqual(['setOutputDevice', 'plughw:2,0']);
        expect(lastState().outputDevice).toBe(1);
    });

    it('state reports the output from the start: 0 on the default device', () => {
        mixer.emit('trackChange', mixer.state);
        expect(lastState().outputDevice).toBe(0);
    });

    it('state starts at 1 when the configured device is HDMI', () => {
        handler.stop();
        const hdmiMixer = new FakeMixer();
        hdmiMixer.alsaDevice = 'plughw:2,0';
        const h = new MQTTHandler({ mqttClient: mqtt, mixer: hdmiMixer, resolver, samples: new Map(), clientId: 'audio-0000', deviceId: 'audio1' });
        h.start();
        expect(lastState().outputDevice).toBe(1);
        h.stop();
    });

    it('token message updates resolver', () => {
        mqtt.topicHandlers['audio-0000/controller/token']({ token: 'abc' });
        expect(resolver.token).toBe('abc');
    });

    it('publishes state on mixer trackChange', () => {
        const before = mqtt.statePublished.length;
        mixer.emit('trackChange', mixer.state);
        expect(mqtt.statePublished.length).toBeGreaterThan(before);
        expect(mqtt.statePublished[mqtt.statePublished.length - 1].id).toBe('audio1');
    });

    it('rejects trackId >= maxTracks with a clear error (no setTrack call)', async () => {
        const errorCalls = [];
        const originalWarn = handler.logger.warn;
        const originalError = handler.logger.error;
        handler.logger = { ...handler.logger, warn: () => {}, error: (...a) => errorCalls.push(a) };
        await send('play', { url: '/tmp/x.wav', trackId: 99 });
        await new Promise((r) => setImmediate(r));
        expect(mixer.ops.find((o) => o[0] === 'setTrack')).toBeUndefined();
        expect(errorCalls.length).toBeGreaterThan(0);
        expect(errorCalls[0].join(' ')).toMatch(/invalid trackId 99/);
        handler.logger.warn = originalWarn;
        handler.logger.error = originalError;
    });

    it('matches preloaded samples by nested path key', async () => {
        const decoded = { pcm: Buffer.alloc(8) };
        handler.samples.set('sfx/door', decoded);
        await send('play', { url: 'http://host/assets/sfx/door.wav', trackId: 0 });
        await new Promise((r) => setImmediate(r));
        const op = mixer.ops.find((o) => o[0] === 'setTrack');
        expect(op).toBeDefined();
        // SampleSource exposes pcm; StreamSource does not
        expect(op[2].pcm).toBe(decoded.pcm);
    });

    it('matches flat samples by basename', async () => {
        const decoded = { pcm: Buffer.alloc(8) };
        handler.samples.set('door', decoded);
        await send('play', { url: '/tmp/somewhere/door.wav', trackId: 0 });
        await new Promise((r) => setImmediate(r));
        const op = mixer.ops.find((o) => o[0] === 'setTrack');
        expect(op[2].pcm).toBe(decoded.pcm);
    });
});
