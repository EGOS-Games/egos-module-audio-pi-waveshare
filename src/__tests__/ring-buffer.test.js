const RingBuffer = require('../ring-buffer');

describe('RingBuffer', () => {
    it('reports empty on creation', () => {
        const rb = new RingBuffer(16);
        expect(rb.available).toBe(0);
        expect(rb.free).toBe(16);
    });

    it('writes and reads linearly', () => {
        const rb = new RingBuffer(16);
        rb.write(Buffer.from([1, 2, 3, 4]));
        expect(rb.available).toBe(4);
        const out = rb.read(4);
        expect(Array.from(out)).toEqual([1, 2, 3, 4]);
        expect(rb.available).toBe(0);
    });

    it('wraps around correctly', () => {
        const rb = new RingBuffer(8);
        rb.write(Buffer.from([1, 2, 3, 4, 5, 6]));
        rb.read(4);
        rb.write(Buffer.from([7, 8, 9, 10]));
        expect(rb.available).toBe(6);
        const out = rb.read(6);
        expect(Array.from(out)).toEqual([5, 6, 7, 8, 9, 10]);
    });

    it('rejects writes exceeding free space', () => {
        const rb = new RingBuffer(4);
        expect(() => rb.write(Buffer.from([1, 2, 3, 4, 5]))).toThrow(/overflow/);
    });

    it('returns null on under-read', () => {
        const rb = new RingBuffer(8);
        rb.write(Buffer.from([1, 2]));
        expect(rb.read(4)).toBeNull();
    });

    it('clears state', () => {
        const rb = new RingBuffer(8);
        rb.write(Buffer.from([1, 2, 3]));
        rb.clear();
        expect(rb.available).toBe(0);
        expect(rb.free).toBe(8);
    });
});
