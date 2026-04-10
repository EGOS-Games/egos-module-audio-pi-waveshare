class RingBuffer {
    constructor(capacity) {
        this.capacity = capacity;
        this.buf = Buffer.alloc(capacity);
        this.readIdx = 0;
        this.writeIdx = 0;
        this.size = 0;
    }
    get available() { return this.size; }
    get free() { return this.capacity - this.size; }

    write(chunk) {
        if (chunk.length > this.free) throw new Error(`RingBuffer overflow: need ${chunk.length}, free ${this.free}`);
        const firstPart = Math.min(chunk.length, this.capacity - this.writeIdx);
        chunk.copy(this.buf, this.writeIdx, 0, firstPart);
        if (firstPart < chunk.length) chunk.copy(this.buf, 0, firstPart);
        this.writeIdx = (this.writeIdx + chunk.length) % this.capacity;
        this.size += chunk.length;
    }

    read(n) {
        if (n > this.size) return null;
        const out = Buffer.alloc(n);
        const firstPart = Math.min(n, this.capacity - this.readIdx);
        this.buf.copy(out, 0, this.readIdx, this.readIdx + firstPart);
        if (firstPart < n) this.buf.copy(out, firstPart, 0, n - firstPart);
        this.readIdx = (this.readIdx + n) % this.capacity;
        this.size -= n;
        return out;
    }

    clear() {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.size = 0;
    }
}
module.exports = RingBuffer;
