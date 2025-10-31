
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

class EgosVideo {
    constructor() {
        this.deviceToken = null;
        this.tempDir = path.join(os.tmpdir(), 'video-player');

        if (!fs.existsSync(this.tempDir)) {
            fs.mkdirSync(this.tempDir, { recursive: true });
        }
    }

    setDeviceToken(token) {
        this.deviceToken = token || null;
    }

    validateUrl(url) {
        try {
            const parsedUrl = new URL(url);
            return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
        } catch (error) {
            return false;
        }
    }

    sanitizeUrlForLog(url) {
        if (!url) return url;
        try {
            const parsedUrl = new URL(url);
            if (parsedUrl.searchParams.has('deviceToken')) {
                parsedUrl.searchParams.set('deviceToken', '***');
            }
            return parsedUrl.toString();
        } catch (error) {
            return url;
        }
    }

    sanitizePathForLog(pathnameWithQuery) {
        if (!pathnameWithQuery) return pathnameWithQuery;
        try {
            const fakeUrl = new URL(`http://localhost${pathnameWithQuery}`);
            if (fakeUrl.searchParams.has('deviceToken')) {
                fakeUrl.searchParams.set('deviceToken', '***');
            }
            return fakeUrl.pathname + fakeUrl.search;
        } catch (error) {
            return pathnameWithQuery;
        }
    }

    buildUrlWithDeviceToken(url) {
        if (!url || typeof url !== 'string') {
            return url;
        }

        if (!this.deviceToken || !url.startsWith('http')) {
            return url;
        }

        try {
            const parsedUrl = new URL(url);
            parsedUrl.searchParams.set('deviceToken', this.deviceToken);
            return parsedUrl.toString();
        } catch (error) {
            console.error('Failed to append device token to video URL:', error);
            return url;
        }
    }

    async downloadFile(url, { filenamePrefix = 'video' } = {}) {
        const effectiveUrl = this.buildUrlWithDeviceToken(url);

        if (!this.validateUrl(effectiveUrl)) {
            throw new Error(`Invalid URL format: ${url}`);
        }

        const parsedUrl = new URL(effectiveUrl);
        const extension = path.extname(parsedUrl.pathname) || '.mp4';
        const tempFile = path.join(this.tempDir, `${filenamePrefix}-${Date.now()}${extension}`);

        return new Promise((resolve, reject) => {
            const fileStream = fs.createWriteStream(tempFile);
            const options = {
                hostname: parsedUrl.hostname,
                path: parsedUrl.pathname + parsedUrl.search,
                method: 'GET',
                timeout: 5000,
                headers: {
                    'User-Agent': 'Mozilla/5.0',
                    'Accept': '*/*'
                }
            };

            const protocol = parsedUrl.protocol === 'https:' ? https : http;

            const logOptions = {
                ...options,
                path: this.sanitizePathForLog(options.path)
            };

            console.log('Starting video download with options:', JSON.stringify(logOptions));

            const request = protocol.get(options, (response) => {
                if (response.statusCode === 301 || response.statusCode === 302) {
                    fileStream.close();
                    fs.unlink(tempFile, () => {});
                    if (response.headers.location) {
                        const redirectUrl = new URL(response.headers.location, effectiveUrl).toString();
                        console.log(`Following video redirect to: ${this.sanitizeUrlForLog(redirectUrl)}`);
                        resolve(this.downloadFile(redirectUrl, { filenamePrefix }));
                        return;
                    }
                    reject(new Error('Redirect with no location header'));
                    return;
                }

                if (response.statusCode !== 200) {
                    fileStream.close();
                    fs.unlink(tempFile, () => {});
                    reject(new Error(`HTTP Error: ${response.statusCode}`));
                    return;
                }

                response.pipe(fileStream);

                fileStream.on('finish', () => {
                    fileStream.close();
                    resolve(tempFile);
                });

                fileStream.on('error', (err) => {
                    fileStream.close();
                    fs.unlink(tempFile, () => {});
                    reject(err);
                });
            });

            request.on('error', (err) => {
                fileStream.close();
                fs.unlink(tempFile, () => {});
                reject(err);
            });

            request.on('timeout', () => {
                request.destroy();
                fileStream.close();
                fs.unlink(tempFile, () => {});
                reject(new Error('Download timeout'));
            });
        });
    }

    async prepareMedia(url, options = {}) {
        if (!url || !url.startsWith('http')) {
            return url;
        }
        return this.downloadFile(url, options);
    }

    play() { }
    pause() { }
    stop() { }
    setVolume() { }
}

module.exports = EgosVideo;
