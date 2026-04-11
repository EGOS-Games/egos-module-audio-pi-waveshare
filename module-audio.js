const path = require('path');
const os = require('os');
const { MQTTClient, logger } = require('egos-module-sdk');
const config = require('./src/config');
const { Mixer } = require('./src/mixer');
const { UrlResolver } = require('./src/url-resolver');
const { loadSamples } = require('./src/sample-loader');
const { MQTTHandler } = require('./src/mqtt-handler');

async function main() {
    logger.info(`egos-module-audio starting (clientId=${config.clientId}, alsa=${config.alsaDevice})`);

    const samples = await loadSamples(config.samplesDir, { logger, maxBytes: config.maxSampleSizeBytes });
    logger.info(`loaded ${samples.size} preloaded samples from ${config.samplesDir}`);

    const resolver = new UrlResolver({
        cacheDir: path.join(os.tmpdir(), 'egos-av-cache'),
        logger,
    });

    const mixer = new Mixer({
        maxTracks: config.maxTracks,
        alsaDevice: config.alsaDevice,
        logger,
    });
    mixer.on('error', (e) => logger.error('mixer error:', e));

    const mqttClient = new MQTTClient({
        clientId: config.clientId,
        devices: [{ id: 'audio1', type: 'audio', name: 'Audio' }],
    });

    const handler = new MQTTHandler({
        mqttClient, mixer, resolver, samples,
        clientId: config.clientId, deviceId: 'audio1', logger,
    });

    mixer.start();
    handler.start();

    let shuttingDown = false;
    const shutdown = (sig) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info(`shutdown (${sig})`);
        try { handler.stop(); } catch {}
        try { mixer.stop(); } catch {}
        try { mqttClient.cleanup(); } catch {}
        setTimeout(() => process.exit(0), 200);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('uncaughtException', (err) => {
        logger.error('uncaughtException:', err);
        shutdown('uncaughtException');
    });
}

main().catch((err) => {
    console.error('fatal:', err);
    process.exit(1);
});
