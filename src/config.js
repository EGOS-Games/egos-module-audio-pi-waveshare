const path = require('path');
const { BUFFER_FRAMES } = require('./constants');

const config = Object.freeze({
    clientId: process.env.CLIENT_ID || 'av-0000',
    alsaDevice: process.env.ALSA_DEVICE || 'default',
    maxTracks: parseInt(process.env.MAX_TRACKS || '11', 10),
    samplesDir: process.env.SAMPLES_DIR || path.resolve(__dirname, '..', 'data', 'audio'),
    bufferFrames: parseInt(process.env.BUFFER_FRAMES || String(BUFFER_FRAMES), 10),
    logLevel: process.env.LOG_LEVEL || 'info',
    maxSampleSizeBytes: parseInt(process.env.MAX_SAMPLE_SIZE_BYTES || String(20 * 1024 * 1024), 10),
});

module.exports = config;
