'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const MAX_MSG_LEN = 500;
const MAX_CONN_PER_IP = Number(process.env.MAX_CONN_PER_IP) || 30; // campus wifi shares one IP
const RATE_WINDOW_MS = 3000;
const RATE_MAX_MSGS = 5;
const REPORTS_TO_BAN = Number(process.env.REPORTS_TO_BAN) || 3;
const BAN_MS = 30 * 60 * 1000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });

let nextId = 1;
const clients = new Map();           // id -> client
let waiting = null;                  // client waiting for a partner
const ipConns = new Map();           // ip -> count
const bans = new Map();              // key -> expiry timestamp
const reportsAgainst = new Map();    // ip -> Set(reporterIds) (resets on ban)

function getKey(req, ip) {
  try {
    const t = new URL(req.url, 'http://x').searchParams.get('t');
    if (t && /^[a-zA-Z0-9-]{16,64}$/.test(t)) return 't:' + t;
  } catch {}
  return 'ip:' + ip;
}
function getIp(req) {
  const xf = req.headers['x-forwarded-for'];
  return (xf ? xf.split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
}
function send(c, obj) {
  if (c && c.ws.readyState === 1) c.ws.send(JSON.stringify(obj));
}
function broadcastOnline() {
  const msg = JSON.stringify({ type: 'online', count: clients.size });
  for (const c of clients.values()) if (c.ws.readyState === 1) c.ws.send(msg);
}
function isBanned(ip) {
  const exp = bans.get(ip);
  if (!exp) return false;
  if (Date.now() > exp) { bans.delete(ip); return false; }
  return true;
}

function endChat(c, notifyPartner = true) {
  if (waiting === c) waiting = null;
  const p = c.partner;
  c.partner = null;
  c.state = 'idle';
  if (p) {
    p.partner = null;
    p.state = 'idle';
    if (notifyPartner) send(p, { type: 'partner_left' });
  }
}

function findPartner(c) {
  if (c.state !== 'idle') endChat(c);
  if (waiting && waiting !== c && waiting.ws.readyState === 1) {
    const p = waiting;
    waiting = null;
    c.partner = p; p.partner = c;
    c.state = p.state = 'chatting';
    c.lastPartner = p; p.lastPartner = c;
    send(c, { type: 'matched' });
    send(p, { type: 'matched' });
  } else {
    waiting = c;
    c.state = 'waiting';
    send(c, { type: 'waiting' });
  }
}

wss.on('connection', (ws, req) => {
  const ip = getIp(req);
  const key = getKey(req, ip);
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.length && origin && !ALLOWED_ORIGINS.includes(origin)) return ws.close(1008, 'origin');
  if (isBanned(key)) { ws.send(JSON.stringify({ type: 'banned' })); return ws.close(1008, 'banned'); }
  const count = ipConns.get(ip) || 0;
  if (count >= MAX_CONN_PER_IP) return ws.close(1008, 'too many connections');
  ipConns.set(ip, count + 1);

  const c = { id: nextId++, ws, ip, key, state: 'idle', partner: null, lastPartner: null, stamps: [], alive: true };
  clients.set(c.id, c);
  send(c, { type: 'online', count: clients.size });
  broadcastOnline();

  ws.on('pong', () => { c.alive = true; });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m.type !== 'string') return;

    switch (m.type) {
      case 'find':
        findPartner(c);
        break;
      case 'leave':
        endChat(c);
        break;
      case 'msg': {
        if (c.state !== 'chatting' || !c.partner) return;
        const now = Date.now();
        c.stamps = c.stamps.filter(t => now - t < RATE_WINDOW_MS);
        if (c.stamps.length >= RATE_MAX_MSGS) return send(c, { type: 'error', message: 'Slow down a little.' });
        c.stamps.push(now);
        const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_MSG_LEN);
        if (!text) return;
        send(c.partner, { type: 'msg', text });
        break;
      }
      case 'typing':
        if (c.state === 'chatting' && c.partner) send(c.partner, { type: 'typing', on: !!m.on });
        break;
      case 'report': {
        const target = c.partner || c.lastPartner;
        if (!target) return;
        let set = reportsAgainst.get(target.key);
        if (!set) { set = new Set(); reportsAgainst.set(target.key, set); }
        set.add(c.key);
        send(c, { type: 'reported' });
        if (set.size >= REPORTS_TO_BAN) {
          bans.set(target.key, Date.now() + BAN_MS);
          reportsAgainst.delete(target.key);
          send(target, { type: 'banned' });
          target.ws.close(1008, 'banned');
        }
        break;
      }
    }
  });

  ws.on('close', () => {
    endChat(c);
    clients.delete(c.id);
    const n = (ipConns.get(ip) || 1) - 1;
    if (n <= 0) ipConns.delete(ip); else ipConns.set(ip, n);
    broadcastOnline();
  });
  ws.on('error', () => {});
});

// heartbeat: drop dead sockets
setInterval(() => {
  for (const c of clients.values()) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false;
    try { c.ws.ping(); } catch {}
  }
}, 30000);

if (require.main === module) {
  server.listen(PORT, () => console.log(`TECN Strangers running on http://localhost:${PORT}`));
}
module.exports = { server, wss };
