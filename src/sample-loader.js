const fs = require('fs');
const path = require('path');
const { decodeWav } = require('./wav-decoder');

async function walk(dir) {
    const out = [];
    let entries;
    try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
    for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...(await walk(full)));
        else if (e.isFile() && full.toLowerCase().endsWith('.wav')) out.push(full);
    }
    return out;
}

async function loadSamples(dir, { logger = console, maxBytes = Infinity } = {}) {
    const map = new Map();
    const files = await walk(dir);
    for (const file of files) {
        try {
            const stat = await fs.promises.stat(file);
            if (stat.size > maxBytes) {
                logger.warn(`sample ${file} exceeds maxBytes (${stat.size} > ${maxBytes}) — skipping`);
                continue;
            }
            const buf = await fs.promises.readFile(file);
            const decoded = decodeWav(buf);
            const name = path.relative(dir, file).replace(/\\/g, '/').replace(/\.wav$/i, '');
            map.set(name, decoded);
            if (logger.info) logger.info(`loaded sample ${name} (${decoded.pcm.length} bytes)`);
        } catch (err) {
            logger.warn(`failed to load sample ${file}: ${err.message}`);
        }
    }
    return map;
}

module.exports = { loadSamples };
