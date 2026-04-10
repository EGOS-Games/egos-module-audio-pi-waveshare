const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class UrlResolver {
    constructor({ cacheDir, deviceToken = null, logger = console } = {}) {
        this.cacheDir = cacheDir;
        this.deviceToken = deviceToken;
        this.logger = logger;
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    setDeviceToken(token) { this.deviceToken = token || null; }

    _signUrl(url) {
        if (!this.deviceToken) return url;
        try {
            const u = new URL(url);
            u.searchParams.set('deviceToken', this.deviceToken);
            return u.toString();
        } catch { return url; }
    }

    async resolve(source) {
        if (!source) throw new Error('url-resolver: empty source');
        if (!/^https?:\/\//i.test(source)) {
            const local = source.replace(/^file:\/\//, '');
            if (!fs.existsSync(local)) throw new Error(`local file not found: ${local}`);
            return local;
        }
        const effective = this._signUrl(source);
        const hash = crypto.createHash('md5').update(effective).digest('hex');
        const cached = path.join(this.cacheDir, `${hash}.wav`);
        if (fs.existsSync(cached)) return cached;
        await this._download(effective, cached);
        return cached;
    }

    _download(url, dest) {
        return new Promise((resolve, reject) => {
            const mod = url.startsWith('https') ? https : http;
            const req = mod.get(url, { timeout: 10000 }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    return resolve(this._download(new URL(res.headers.location, url).toString(), dest));
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
                }
                const ws = fs.createWriteStream(dest);
                res.pipe(ws);
                ws.on('finish', () => ws.close(() => resolve()));
                ws.on('error', reject);
            });
            req.on('error', reject);
            req.on('timeout', () => { req.destroy(new Error('download timeout')); });
        });
    }
}

module.exports = { UrlResolver };
