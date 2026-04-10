const { Writable } = require('stream');

class FakeAplay extends Writable {
    constructor() {
        super();
        this.chunks = [];
    }
    _write(chunk, enc, cb) {
        this.chunks.push(Buffer.from(chunk));
        cb();
    }
    get totalBytes() { return this.chunks.reduce((a, c) => a + c.length, 0); }
    concat() { return Buffer.concat(this.chunks); }
}

module.exports = { FakeAplay };
