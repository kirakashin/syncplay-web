// WebSocket <-> TCP bridge for Syncplay.
// Every WebSocket connection gets its own TCP connection to ONE fixed Syncplay server.
// WS text message = one Syncplay JSON line. The bridge only frames lines; it doesn't parse the protocol.
'use strict';

const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');

const LISTEN_HOST = process.env.LISTEN_HOST || '127.0.0.1';
const LISTEN_PORT = Number(process.env.LISTEN_PORT || 8998);
const SYNCPLAY_HOST = process.env.SYNCPLAY_HOST || '127.0.0.1';
const SYNCPLAY_PORT = Number(process.env.SYNCPLAY_PORT || 8999);
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS || 100);
const MAX_LINE = 64 * 1024; // Syncplay messages are tiny; playlists are the biggest (~10k chars)

const log = (...a) => console.log(new Date().toISOString(), ...a);

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('ok');
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server, maxPayload: MAX_LINE });

wss.on('connection', (ws, req) => {
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
  if (wss.clients.size > MAX_CLIENTS) {
    ws.close(1013, 'too many clients');
    return;
  }
  log('ws open', ip, 'clients:', wss.clients.size);

  const tcp = net.connect({ host: SYNCPLAY_HOST, port: SYNCPLAY_PORT });
  tcp.setNoDelay(true);
  tcp.setKeepAlive(true, 30_000);
  let buf = '';
  let closed = false;
  const pending = []; // messages from ws before tcp is connected

  const closeAll = (why) => {
    if (closed) return;
    closed = true;
    log('close', ip, why);
    try { tcp.destroy(); } catch {}
    try { ws.close(1000, String(why).slice(0, 100)); } catch {}
  };

  tcp.on('connect', () => {
    for (const m of pending) tcp.write(m);
    pending.length = 0;
  });

  tcp.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.trim() && ws.readyState === ws.OPEN) ws.send(line);
    }
    if (buf.length > MAX_LINE) closeAll('line too long from server');
  });

  tcp.on('error', (e) => closeAll('tcp error: ' + e.message));
  tcp.on('close', () => closeAll('tcp closed'));

  ws.on('message', (data, isBinary) => {
    if (isBinary) return closeAll('binary not allowed');
    const line = data.toString('utf8').replace(/[\r\n]+/g, ' ') + '\r\n';
    if (tcp.connecting) pending.push(line);
    else tcp.write(line);
  });
  ws.on('close', () => closeAll('ws closed'));
  ws.on('error', (e) => closeAll('ws error: ' + e.message));
});

// Drop dead browser connections
const interval = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);
wss.on('connection', (ws) => { ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; }); });
wss.on('close', () => clearInterval(interval));

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  log(`syncplay-ws-bridge listening on ${LISTEN_HOST}:${LISTEN_PORT} -> ${SYNCPLAY_HOST}:${SYNCPLAY_PORT}`);
});
