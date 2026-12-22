const http = require('node:http');
const crypto = require('node:crypto');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const yaml = require('js-yaml');

function parseKeyHashes(raw = '') {
  const error = () => new Error('CLIENT_KEY_HASHES must contain a 64-character SHA256 hash, a comma-separated list of hashes, or a JSON array of hashes. Paste only the value, without code fences.');
  let value = String(raw).trim().replace(/[“”]/g, '"');
  if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).trim();
  if (!value) throw error();
  let hashes;
  if (value.startsWith('[') || value.startsWith('"')) {
    try { hashes = JSON.parse(value); } catch (_) { throw error(); }
    if (typeof hashes === 'string') hashes = [hashes];
  } else {
    hashes = value.split(/[,\s]+/);
  }
  if (!Array.isArray(hashes) || !hashes.length || hashes.some(h => typeof h !== 'string' || !/^[a-f0-9]{64}$/i.test(h.trim()))) throw error();
  return [...new Set(hashes.map(h => h.trim().toLowerCase()))];
}

function createUpdateServer({githubToken, keyHashes, repo, fetchImpl = fetch}) {
  if (!githubToken || !Array.isArray(keyHashes) || !keyHashes.length || keyHashes.some(h => !/^[a-f0-9]{64}$/.test(h))) {
    throw new Error('Configure GITHUB_RELEASE_TOKEN and CLIENT_KEY_HASHES (a JSON array of SHA256 hashes).');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) throw new Error('Invalid GitHub repository.');
  let cached;
  const attempts = new Map();
  const sweep = setInterval(() => {const now = Date.now(); for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);}, 60000);
  sweep.unref();
  const api = async resource => {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/${resource}`, {
      headers: {Authorization: `Bearer ${githubToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'strategy-optimizer-updates'},
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error('Release unavailable');
    return response.json();
  };
  const assetResponse = async (assetId, range) => {
    const headers = {Authorization: `Bearer ${githubToken}`, Accept: 'application/octet-stream', 'User-Agent': 'strategy-optimizer-updates'};
    if (range) headers.Range = range;
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/assets/${assetId}`, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(120000)
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const target = new URL(response.headers.get('location'));
    if (target.protocol !== 'https:' || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) throw new Error('Invalid asset host');
    // Never send the server's GitHub credential to a redirected asset host.
    return fetchImpl(target, {headers: range ? {Range: range} : {}, signal: AbortSignal.timeout(120000)});
  };
  const latest = async () => {
    if (cached && cached.until > Date.now()) return cached;
    const release = await api('releases/latest');
    if (release.draft || release.prerelease || !Number.isSafeInteger(release.id)) throw new Error('Stable release unavailable');
    const asset = release.assets.find(a => a.name === 'latest.yml');
    if (!asset) throw new Error('Manifest unavailable');
    const response = await assetResponse(asset.id);
    if (!response.ok) throw new Error('Manifest unavailable');
    const text = await response.text();
    if (text.length > 100000) throw new Error('Manifest too large');
    const manifest = yaml.load(text);
    if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Invalid manifest');
    const files = manifest.files.map(file => {
      const name = decodeURIComponent(file.url);
      const match = release.assets.find(a => a.name === name && /\.exe$/.test(name));
      if (!match || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) throw new Error('Invalid installer');
      return {...file, url: `assets/${release.id}/${match.id}/${encodeURIComponent(name)}`};
    });
    manifest.files = files;
    manifest.path = files[0].url;
    manifest.sha512 = files[0].sha512;
    cached = {release, body: yaml.dump(manifest), until: Date.now() + 30000};
    return cached;
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reply = (code, text) => {res.writeHead(code, {'Content-Type': 'text/plain'}); res.end(text);};
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method !== 'GET') return reply(405, 'Method not allowed');
      if (url.pathname === '/health') return reply(200, 'ok');
      const ip = req.socket.remoteAddress;
      // Bound unauthenticated abuse without trusting spoofable forwarded headers.
      let entry = attempts.get(ip);
      if (!entry || entry.until < Date.now()) {entry = {count: 0, until: Date.now() + 60000}; attempts.set(ip, entry);}
      if (entry.count >= 60) return reply(429, 'Too many failed requests');
      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      const digest = crypto.createHash('sha256').update(token).digest();
      if (!token || !keyHashes.some(h => crypto.timingSafeEqual(Buffer.from(h, 'hex'), digest))) {entry.count++; return reply(401, 'Activation required');}
      if (url.pathname === '/updates/latest.yml') {
        const info = await latest();
        res.writeHead(200, {'Content-Type': 'text/yaml'}); return res.end(info.body);
      }
      const match = /^\/updates\/assets\/(\d+)\/(\d+)\/([^/]+)$/.exec(url.pathname);
      if (!match) return reply(404, 'Not found');
      const [, releaseId, assetId, encodedName] = match;
      const release = cached?.release.id === Number(releaseId) ? cached.release : await api(`releases/${releaseId}`);
      if (release.draft || release.prerelease) return reply(404, 'Not found');
      const asset = release.assets.find(a => a.id === Number(assetId) && a.name === decodeURIComponent(encodedName) && /\.(exe|blockmap)$/.test(a.name));
      if (!asset) return reply(404, 'Not found');
      const range = req.headers.range;
      if (range && !/^bytes=\d+-\d*$/.test(range)) return reply(416, 'Unsupported range');
      const upstream = await assetResponse(asset.id, range);
      if (![200, 206].includes(upstream.status) || !upstream.body) return reply(502, 'Download unavailable');
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        if (upstream.headers.has(name)) res.setHeader(name, upstream.headers.get(name));
      }
      res.writeHead(upstream.status, {'Content-Type': 'application/octet-stream'});
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch (_) {
      if (res.headersSent) res.destroy(); else reply(503, 'Update service unavailable');
    }
  });
  server.on('close', () => clearInterval(sweep));
  return server;
}
if (require.main === module) {
  const hashes = parseKeyHashes(process.env.CLIENT_KEY_HASHES);
  createUpdateServer({githubToken: process.env.GITHUB_RELEASE_TOKEN, keyHashes: hashes, repo: process.env.GITHUB_RELEASE_REPO}).listen(Number(process.env.PORT) || 3000, '0.0.0.0', () => console.log('Update service started'));
}
module.exports = {createUpdateServer, parseKeyHashes};
