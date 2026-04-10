jest.useFakeTimers();
const { Mixer } = require('../mixer');
const { SampleSource } = require('../sample-source');
const { FakeAplay } = require('./helpers/fake-aplay');
const { BYTES_PER_FRAME, BUFFER_FRAMES, BUFFER_BYTES } = require('../constants');

const makePcm = (nFrames, sampleValue) => {
    const b = Buffer.alloc(nFrames * BYTES_PER_FRAME);
    for (let i = 0; i < nFrames; i++) {
        b.writeInt16LE(sampleValue, i * BYTES_PER_FRAME);
        b.writeInt16LE(sampleValue, i * BYTES_PER_FRAME + 2);
    }
    return b;
};

describe('Mixer', () => {
    let sink, mixer;
    beforeEach(() => {
        sink = new FakeAplay();
        mixer = new Mixer({ maxTracks: 4, sink });
        mixer.start();
    });
    afterEach(() => { mixer.stop(); });

    it('writes silence to sink when no tracks active', () => {
        jest.advanceTimersByTime(30);
        expect(sink.totalBytes).toBe(BUFFER_BYTES);
        expect(sink.concat().equals(Buffer.alloc(BUFFER_BYTES))).toBe(true);
    });

    it('writes a single track through to sink', () => {
        const src = new SampleSource({ id: 't', pcm: makePcm(BUFFER_FRAMES * 2, 1000), loop: false });
        mixer.setTrack(0, src);
        jest.advanceTimersByTime(30);
        const out = sink.concat();
        expect(out.readInt16LE(0)).toBe(1000);
    });

    it('sums two tracks', () => {
        mixer.setTrack(0, new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) }));
        mixer.setTrack(1, new SampleSource({ id: 'b', pcm: makePcm(BUFFER_FRAMES * 2, 2000) }));
        jest.advanceTimersByTime(30);
        expect(sink.concat().readInt16LE(0)).toBe(3000);
    });

    it('applies per-track volume', () => {
        mixer.setTrack(0, new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 10000), volume: 0.5 }));
        jest.advanceTimersByTime(30);
        expect(sink.concat().readInt16LE(0)).toBeCloseTo(5000, -2);
    });

    it('replacing a slot stops the previous track', () => {
        const a = new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) });
        const stopSpy = jest.fn();
        a.on('stop', stopSpy);
        mixer.setTrack(0, a);
        mixer.setTrack(0, new SampleSource({ id: 'b', pcm: makePcm(BUFFER_FRAMES * 2, 2000) }));
        expect(stopSpy).toHaveBeenCalled();
    });

    it('clearTrack stops the track and frees the slot', () => {
        const a = new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) });
        mixer.setTrack(0, a);
        mixer.clearTrack(0);
        expect(mixer.getTrack(0)).toBeNull();
    });

    it('getState reflects active tracks', () => {
        mixer.setTrack(2, new SampleSource({ id: 'x', pcm: makePcm(BUFFER_FRAMES * 2, 500), volume: 0.7 }));
        const state = mixer.getState();
        expect(state.tracks).toHaveLength(1);
        expect(state.tracks[0]).toMatchObject({ slot: 2, id: 'x', volume: 0.7 });
    });

    it('_tick is a no-op when sink is null (sink death during swap)', () => {
        mixer.setTrack(0, new SampleSource({ id: 'a', pcm: makePcm(BUFFER_FRAMES * 2, 1000) }));
        mixer.sink = null;
        expect(() => jest.advanceTimersByTime(30)).not.toThrow();
        expect(sink.totalBytes).toBe(0);
    });
});
