const { SAMPLE_RATE } = require('./constants');

function decodeWav(buf) {
    if (buf.length < 44) throw new Error('WAV truncated: header too small');
    if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Not a RIFF file');
    if (buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAVE file');
    if (buf.toString('ascii', 12, 16) !== 'fmt ') throw new Error('Missing fmt chunk');

    const fmtSize = buf.readUInt32LE(16);
    const format = buf.readUInt16LE(20);
    const channels = buf.readUInt16LE(22);
    const sampleRate = buf.readUInt32LE(24);
    const bitsPerSample = buf.readUInt16LE(34);

    if (format !== 1) throw new Error(`Only PCM (format 1) supported, got format ${format}`);
    if (bitsPerSample !== 16) throw new Error(`Only 16-bit PCM supported, got ${bitsPerSample}-bit`);
    if (sampleRate !== SAMPLE_RATE) throw new Error(`Only 44100 Hz supported, got ${sampleRate}`);
    if (channels !== 1 && channels !== 2) throw new Error(`Only mono/stereo supported, got ${channels} channels`);

    let offset = 20 + fmtSize;
    while (offset + 8 <= buf.length) {
        const id = buf.toString('ascii', offset, offset + 4);
        const size = buf.readUInt32LE(offset + 4);
        if (id === 'data') {
            const end = offset + 8 + size;
            if (end > buf.length) throw new Error('WAV truncated: data chunk extends past buffer');
            let pcm = buf.subarray(offset + 8, end);
            if (channels === 1) {
                const stereo = Buffer.alloc(pcm.length * 2);
                for (let i = 0; i < pcm.length; i += 2) {
                    const sample = pcm.readInt16LE(i);
                    stereo.writeInt16LE(sample, i * 2);
                    stereo.writeInt16LE(sample, i * 2 + 2);
                }
                pcm = stereo;
            }
            return { sampleRate, channels: 2, bitsPerSample, pcm };
        }
        offset += 8 + size;
    }
    throw new Error('WAV truncated: no data chunk found');
}

module.exports = { decodeWav };
