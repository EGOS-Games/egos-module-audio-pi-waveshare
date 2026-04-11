const fs = require('fs');
const path = require('path');
const { BUFFER_FRAMES } = require('./constants');

// Derive a stable clientId from the Pi's network interface MAC address so
// every deployed audio module has a unique MQTT identity without manual
// per-host configuration. The last 6 hex chars of the MAC are short enough
// to be human-readable and unique across a realistic fleet. Falls back to
// `audio-0000` on non-Pi dev machines where neither wlan0 nor eth0 exists.
// CLIENT_ID env var still wins if set.
function deriveClientId() {
    if (process.env.CLIENT_ID) return process.env.CLIENT_ID;
    const ifaces = ['wlan0', 'eth0'];
    for (const iface of ifaces) {
        try {
            const raw = fs.readFileSync(`/sys/class/net/${iface}/address`, 'utf8').trim();
            if (raw && raw !== '00:00:00:00:00:00') {
                const suffix = raw.replace(/:/g, '').slice(-6).toLowerCase();
                return `audio-${suffix}`;
            }
        } catch {}
    }
    return 'audio-0000';
}

const config = Object.freeze({
    clientId: deriveClientId(),
    alsaDevice: process.env.ALSA_DEVICE || 'default',
    maxTracks: parseInt(process.env.MAX_TRACKS || '11', 10),
    samplesDir: process.env.SAMPLES_DIR || path.resolve(__dirname, '..', 'data', 'audio'),
    bufferFrames: parseInt(process.env.BUFFER_FRAMES || String(BUFFER_FRAMES), 10),
    logLevel: process.env.LOG_LEVEL || 'info',
    maxSampleSizeBytes: parseInt(process.env.MAX_SAMPLE_SIZE_BYTES || String(20 * 1024 * 1024), 10),
});

module.exports = config;
