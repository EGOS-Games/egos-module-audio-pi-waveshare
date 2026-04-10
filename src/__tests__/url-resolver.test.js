const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { UrlResolver } = require('../url-resolver');
const { makeWav } = require('./helpers/wav-fixture');

describe('UrlResolver', () => {
    let server, port, wav, cacheDir;
    beforeAll((done) => {
        wav = makeWav({ frames: 20 });
        server = http.createServer((req, res) => {
            if (req.url.startsWith('/good')) { res.writeHead(200); res.end(wav); }
            else { res.writeHead(404); res.end(); }
        });
        server.listen(0, () => { port = server.address().port; done(); });
    });
    afterAll((done) => { server.close(done); });
    beforeEach(() => {
        cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urlcache-'));
    });
    afterEach(() => { fs.rmSync(cacheDir, { recursive: true, force: true }); });

    it('returns file:// and local paths as-is', async () => {
        const r = new UrlResolver({ cacheDir });
        const tmp = path.join(cacheDir, 'local.wav');
        fs.writeFileSync(tmp, wav);
        expect(await r.resolve(tmp)).toBe(tmp);
    });

    it('downloads and caches an http URL', async () => {
        const r = new UrlResolver({ cacheDir });
        const p = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
        expect(fs.existsSync(p)).toBe(true);
        expect(fs.readFileSync(p).length).toBe(wav.length);
    });

    it('returns cached path on second call', async () => {
        const r = new UrlResolver({ cacheDir });
        const p1 = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
        const p2 = await r.resolve(`http://127.0.0.1:${port}/good.wav`);
        expect(p1).toBe(p2);
    });

    it('appends device token as query param', async () => {
        const r = new UrlResolver({ cacheDir, deviceToken: 'abc' });
        let seenUrl = null;
        server.removeAllListeners('request');
        server.on('request', (req, res) => { seenUrl = req.url; res.writeHead(200); res.end(wav); });
        await r.resolve(`http://127.0.0.1:${port}/good.wav`);
        expect(seenUrl).toContain('deviceToken=abc');
    });

    it('throws on 404', async () => {
        const r = new UrlResolver({ cacheDir });
        // Restore original handler
        server.removeAllListeners('request');
        server.on('request', (req, res) => {
            if (req.url.startsWith('/good')) { res.writeHead(200); res.end(wav); }
            else { res.writeHead(404); res.end(); }
        });
        await expect(r.resolve(`http://127.0.0.1:${port}/missing.wav`)).rejects.toThrow();
    });
});
