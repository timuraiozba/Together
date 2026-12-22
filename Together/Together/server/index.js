// Together server: serves the site and relays messages between people in a room.
// Settings come from environment variables or server/.env (see .env.example).

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Rooms, Bucket } from './rooms.js';
import { FRAME_HOSTS } from '../web/js/sources.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, '..', 'web');

// ---- settings ---------------------------------------------------------------

try { process.loadEnvFile(path.join(here, '.env')); } catch { /* no .env file: defaults are fine */ }
const env = process.env;
const PORT = Number(env.PORT) || 3000;
const HOST = env.HOST || (env.PORT ? '0.0.0.0' : '127.0.0.1');
const PROXIES = Math.max(0, parseInt(env.TRUST_PROXY || '0', 10) || 0);
const ORIGINS = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

/** Short-lived TURN logins. The TURN secret itself never leaves this process. */
function ice(memberId) {
  const servers = [];
  if (env.STUN_URL !== 'none') servers.push({ urls: env.STUN_URL || 'stun:stun.cloudflare.com:3478' });
  if (env.TURN_URL && env.TURN_SECRET) {
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${memberId}`;
    const credential = crypto.createHmac('sha1', env.TURN_SECRET).update(username).digest('base64');
    servers.push({ urls: env.TURN_URL.split(',').map((s) => s.trim()), username, credential });
  }
  return { servers, relayOnly: env.TURN_ONLY === '1' && !!env.TURN_URL };
}

// ---- the site -----------------------------------------------------------------

const CSP = [
  "default-src 'none'",
  "script-src 'self'",                 // no inline scripts, no third-party scripts, ever
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "manifest-src 'self'",
  "connect-src 'self' https:",         // HLS/DASH streams and the archive.org style lookups
  "media-src 'self' https: blob:",
  `frame-src ${FRAME_HOSTS.join(' ')}`, // only the sites on the list can be embedded
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // YouTube refuses to play (error 153) without an origin, so send that and nothing more.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(self)',
  'X-Robots-Tag': 'noindex',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

// Every file is read once at start-up. Requests are looked up in this map and
// never touch the disk, so there is no path to trick the server with.
const files = new Map();
(function load(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { load(full); continue; }
    const type = TYPES[path.extname(e.name)];
    if (!type) continue;
    const body = fs.readFileSync(full);
    const url = `/${path.relative(WEB, full).split(path.sep).join('/')}`;
    files.set(url, {
      body, type,
      gz: /^(font|image\/png)/.test(type) ? null : zlib.gzipSync(body, { level: 9 }),
      etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 20)}"`,
    });
  }
})(WEB);
files.set('/', files.get('/index.html'));
files.set('/guide', files.get('/guide.html'));

const server = http.createServer({ maxHeaderSize: 16_384 }, (req, res) => {
  for (const k in HEADERS) res.setHeader(k, HEADERS[k]);
  if (PROXIES && req.headers['x-forwarded-proto'] === 'https')
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');

  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }

  const f = files.get(url);
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Nothing here. Go back to the home page.'); return; }
  res.setHeader('ETag', f.etag);
  res.setHeader('Cache-Control', /^\/(fonts|vendor)\//.test(url) ? 'public, max-age=604800' : 'no-cache');
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304).end(); return; }
  res.setHeader('Content-Type', f.type);
  const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  res.setHeader('Vary', 'Accept-Encoding');
  if (gz) res.setHeader('Content-Encoding', 'gzip');
  const body = gz ? f.gz : f.body;
  res.writeHead(200, { 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
});
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;

// ---- live connections -----------------------------------------------------------

const rooms = new Rooms({ ice });
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
const MAX_PER_IP = 40;
const perIp = new Map(); // ip -> { open, tries, creates }; memory only, forgotten when idle

function ipOf(req) {
  if (PROXIES) {
    const list = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length >= PROXIES) return list[list.length - PROXIES];
  }
  return req.socket.remoteAddress;
}

function originOk(req) {
  const o = req.headers.origin;
  if (!o) return false; // browsers always send it
  if (ORIGINS.length) return ORIGINS.includes(o);
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

server.on('upgrade', (req, socket, head) => {
  const refuse = (line) => { socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); };
  socket.on('error', () => {});
  if (req.url !== '/ws') return refuse('404 Not Found');
  if (!originOk(req)) return refuse('403 Forbidden');
  const ip = ipOf(req);
  let slot = perIp.get(ip);
  if (!slot) perIp.set(ip, (slot = { open: 0, tries: new Bucket(12, 0.2), creates: new Bucket(10, 0.05) }));
  if (slot.open >= MAX_PER_IP) return refuse('429 Too Many Requests');
  slot.open += 1;
  socket.once('close', () => { slot.open -= 1; });
  wss.handleUpgrade(req, socket, head, (ws) => connected(ws, slot));
});

function connected(ws, slot) {
  const conn = {
    send(obj) {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > 4_000_000) { ws.terminate(); return; } // reader is stuck
      ws.send(JSON.stringify(obj));
    },
    close(code) { ws.close(code); },
  };
  const flood = new Bucket(400, 100);
  let seat = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => ws.terminate());
  const idle = setTimeout(() => { if (!seat) ws.close(4000); }, 20_000);

  ws.on('message', (data, binary) => {
    if (binary || !flood.take()) { ws.close(1008); return; }
    let m;
    try { m = JSON.parse(data); } catch { ws.close(1003); return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;

    if (seat) {
      // One odd message must never take the whole server down.
      try { rooms.handle(seat.room, seat.member, m); } catch { ws.close(1011); }
      return;
    }

    if (m.t !== 'create' && m.t !== 'join') return;
    // Guessing codes is hopeless anyway (31^10 of them), and this makes it slow too.
    const bucket = m.t === 'create' ? slot.creates : slot.tries;
    if (m.t === 'join' ? bucket.left < 1 && !bucket.take() : !bucket.take()) {
      conn.send({ t: 'error', code: 'too_many' });
      return;
    }
    const r = m.t === 'create' ? rooms.create(conn, m) : rooms.join(conn, m);
    if (r.failed) bucket.take(); // only wrong guesses count
    if (r.error) { conn.send({ t: 'error', code: r.error }); return; }
    seat = r;
    clearTimeout(idle);
  });

  ws.on('close', () => {
    clearTimeout(idle);
    if (seat) rooms.dropped(seat.room, seat.member, conn);
  });
}

const beat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
  rooms.sweep();
  for (const [ip, s] of perIp) if (!s.open && Date.now() - Math.max(s.tries.at, s.creates.at) > 600_000) perIp.delete(ip);
}, 20_000);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  clearInterval(beat);
  for (const ws of wss.clients) ws.close(1012);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Together is running.\n  Open http://localhost:${server.address().port}\n\n  Press Ctrl+C to stop.\n`);
});
