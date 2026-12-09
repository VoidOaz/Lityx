'use strict';

const { parentPort, workerData } = require('worker_threads');
const net = require('net');
const dgram = require('dgram');
const http = require('http');
const https = require('https');
const dns = require('dns');
const os = require('os');
const crypto = require('crypto');

const { ctrlBuf, dataBuf, overflowPort } = workerData;
const ctrl = new Int32Array(ctrlBuf);
const dataBytes = Buffer.from(dataBuf);

function replyOk(payload) {
  const json = JSON.stringify(payload === undefined ? null : payload);
  const len = Buffer.byteLength(json, 'utf8');
  if (len <= dataBytes.length) {
    dataBytes.write(json, 0, len, 'utf8');
    Atomics.store(ctrl, 4, len);
    Atomics.store(ctrl, 2, 0);
  } else {
    (overflowPort || parentPort).postMessage({ overflow: json });
    Atomics.store(ctrl, 4, -1);
    Atomics.store(ctrl, 2, 0);
  }
  Atomics.store(ctrl, 1, 1);
  Atomics.notify(ctrl, 1, 1);
}

function replyErr(msg) {
  const str = String(msg || 'I/O error');
  const len = Math.min(dataBytes.length, Buffer.byteLength(str, 'utf8'));
  dataBytes.write(str, 0, len, 'utf8');
  Atomics.store(ctrl, 4, len);
  Atomics.store(ctrl, 2, 1);
  Atomics.store(ctrl, 1, 1);
  Atomics.notify(ctrl, 1, 1);
}

// ----------------------------------------------------------------------------
// TCP / UDP STATE
// ----------------------------------------------------------------------------
let nextHandle = 1;
const tcpServers = new Map(); // id -> { server, port, acceptQueue: [], waiters: [] }
const tcpSockets = new Map(); // id -> { sock, chunks: [], waiters: [], closed: false, msgBuf: Buffer }
const udpSockets = new Map(); // id -> { sock, packets: [], waiters: [], port }
let lastUdpPeer = '';

function notifySocketData(st) {
  if (st.waiters.length > 0) {
    const w = st.waiters.shift();
    w();
  }
}

function attachTcpSocket(sock) {
  const id = nextHandle++;
  sock.setNoDelay(true);
  const st = {
    id,
    sock,
    chunks: [],
    totalLen: 0,
    msgBuf: Buffer.alloc(0),
    waiters: [],
    closed: false,
  };
  tcpSockets.set(id, st);
  sock.on('data', (buf) => {
    st.chunks.push(buf);
    st.totalLen += buf.length;
    notifySocketData(st);
  });
  sock.on('close', () => {
    st.closed = true;
    while (st.waiters.length > 0) {
      st.waiters.shift()();
    }
  });
  sock.on('error', () => {
    st.closed = true;
    while (st.waiters.length > 0) {
      st.waiters.shift()();
    }
  });
  return id;
}

function drainChunks(st, maxBytes) {
  if (st.chunks.length === 0) return Buffer.alloc(0);
  const all = st.chunks.length === 1 ? st.chunks[0] : Buffer.concat(st.chunks, st.totalLen);
  if (!maxBytes || all.length <= maxBytes) {
    st.chunks.length = 0;
    st.totalLen = 0;
    return all;
  }
  const head = all.subarray(0, maxBytes);
  const tail = Buffer.from(all.subarray(maxBytes));
  st.chunks = [tail];
  st.totalLen = tail.length;
  return head;
}

function waitSocketData(st, timeoutMs) {
  if (st.totalLen > 0 || st.closed) return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      if (timer) clearTimeout(timer);
      const idx = st.waiters.indexOf(done);
      if (idx >= 0) st.waiters.splice(idx, 1);
      resolve();
    };
    st.waiters.push(done);
    if (timeoutMs > 0) {
      timer = setTimeout(done, timeoutMs);
    }
  });
}

// ----------------------------------------------------------------------------
// REMOTE RPC SERVER STATE
// ----------------------------------------------------------------------------
const remoteServers = new Map();

function hmacSign(secret, str) {
  return crypto.createHmac('sha256', secret).update(str).digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function sendFrame(sock, obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32BE(payload.length, 0);
  sock.write(Buffer.concat([hdr, payload]));
}

function cleanupNonces(srv) {
  const now = Date.now();
  if (srv.seenNonces.size < 256) return;
  for (const [k, ts] of srv.seenNonces.entries()) {
    if (now - ts > 65000) srv.seenNonces.delete(k);
  }
}

// ----------------------------------------------------------------------------
// LIVE 2D GAME HTML5 CANVAS VIEWER STATE
// ----------------------------------------------------------------------------
const liveGames = new Map();

function buildGameViewerHtml(title, width, height) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${String(title).replace(/[<>&"]/g, '')} — Lityx 2D Engine</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; background: #0b0e14; color: #e2e8f0; font-family: system-ui, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .bar { margin-bottom: 10px; font-size: 13px; color: #94a3b8; display: flex; gap: 16px; }
  canvas { border: 1px solid #334155; background: #000; image-rendering: pixelated; box-shadow: 0 16px 48px rgba(0,0,0,0.6); max-width: 96vw; max-height: 85vh; }
</style>
</head>
<body>
  <div class="bar"><strong>${String(title).replace(/[<>&"]/g, '')}</strong><span id="fps">FPS: --</span><span>Use keyboard / mouse inside window</span></div>
  <canvas id="screen" width="${width}" height="${height}"></canvas>
  <script>
    const canvas = document.getElementById('screen');
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(${width}, ${height});
    let frames = 0, lastT = performance.now();
    async function pollFrame() {
      try {
        const res = await fetch('/frame');
        if (res.ok) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength === imgData.data.length) {
            imgData.data.set(new Uint8ClampedArray(buf));
            ctx.putImageData(imgData, 0, 0);
            frames++;
            const now = performance.now();
            if (now - lastT >= 500) {
              document.getElementById('fps').textContent = 'FPS: ' + Math.round((frames * 1000) / (now - lastT));
              frames = 0; lastT = now;
            }
          }
        }
      } catch {}
      requestAnimationFrame(pollFrame);
    }
    requestAnimationFrame(pollFrame);
    function postEv(ev) {
      fetch('/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ev) }).catch(() => {});
    }
    window.addEventListener('keydown', (e) => { postEv({ type: 'key', key: e.key, code: e.code, down: true }); });
    window.addEventListener('keyup', (e) => { postEv({ type: 'key', key: e.key, code: e.code, down: false }); });
    canvas.addEventListener('mousemove', (e) => {
      const r = canvas.getBoundingClientRect();
      postEv({ type: 'mouse', x: Math.floor((e.clientX - r.left) * (${width} / r.width)), y: Math.floor((e.clientY - r.top) * (${height} / r.height)) });
    });
    canvas.addEventListener('mousedown', () => postEv({ type: 'mousedown', down: true }));
    canvas.addEventListener('mouseup', () => postEv({ type: 'mousedown', down: false }));
  </script>
</body>
</html>`;
}

// ----------------------------------------------------------------------------
// MESSAGE HANDLER
// ----------------------------------------------------------------------------
const handlers = {
  async tcp_listen({ host, port }) {
    const server = net.createServer((sock) => {
      const id = attachTcpSocket(sock);
      const st = tcpServers.get(srvId);
      if (!st) { sock.destroy(); return; }
      if (st.acceptWaiters.length > 0) {
        st.acceptWaiters.shift()(id);
      } else {
        st.acceptQueue.push(id);
      }
    });
    const srvId = nextHandle++;
    const entry = { id: srvId, server, port: 0, acceptQueue: [], acceptWaiters: [] };
    tcpServers.set(srvId, entry);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host || '0.0.0.0', () => {
        entry.port = server.address().port;
        resolve();
      });
    });
    return { id: srvId, port: entry.port };
  },

  async tcp_accept({ serverId, timeoutMs }) {
    const st = tcpServers.get(serverId);
    if (!st) return 0;
    if (st.acceptQueue.length > 0) return st.acceptQueue.shift();
    return new Promise((resolve) => {
      let timer = null;
      const done = (cid) => {
        if (timer) clearTimeout(timer);
        const idx = st.acceptWaiters.indexOf(done);
        if (idx >= 0) st.acceptWaiters.splice(idx, 1);
        resolve(cid || 0);
      };
      st.acceptWaiters.push(done);
      const t = Number(timeoutMs) || 0;
      if (t > 0) timer = setTimeout(() => done(0), t);
    });
  },

  async tcp_connect({ host, port, timeoutMs }) {
    return new Promise((resolve) => {
      const sock = net.createConnection({ host: host || '127.0.0.1', port: Number(port) });
      let done = false;
      const t = setTimeout(() => {
        if (!done) { done = true; sock.destroy(); resolve(0); }
      }, Number(timeoutMs) > 0 ? Number(timeoutMs) : 5000);
      sock.once('connect', () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(attachTcpSocket(sock));
      });
      sock.once('error', () => {
        if (!done) { done = true; clearTimeout(t); resolve(0); }
      });
    });
  },

  async tcp_send({ sockId, data }) {
    const st = tcpSockets.get(sockId);
    if (!st || st.closed) return -1;
    const buf = Buffer.from(String(data), 'utf8');
    await new Promise((resolve, reject) => {
      st.sock.write(buf, (err) => (err ? reject(err) : resolve()));
    });
    return buf.length;
  },

  async tcp_recv({ sockId, maxBytes, timeoutMs }) {
    const st = tcpSockets.get(sockId);
    if (!st) return '';
    await waitSocketData(st, Number(timeoutMs) || 0);
    return drainChunks(st, Number(maxBytes) || 65536).toString('utf8');
  },

  async tcp_send_msg({ sockId, msg }) {
    const st = tcpSockets.get(sockId);
    if (!st || st.closed) return false;
    const body = Buffer.from(String(msg), 'utf8');
    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32BE(body.length, 0);
    body.copy(frame, 4);
    await new Promise((resolve, reject) => {
      st.sock.write(frame, (err) => (err ? reject(err) : resolve()));
    });
    return true;
  },

  async tcp_recv_msg({ sockId, timeoutMs }) {
    const st = tcpSockets.get(sockId);
    if (!st) return '';
    const deadline = Number(timeoutMs) > 0 ? Date.now() + Number(timeoutMs) : 0;
    while (true) {
      if (st.totalLen > 0) {
        const drained = drainChunks(st, 0);
        st.msgBuf = st.msgBuf.length === 0 ? drained : Buffer.concat([st.msgBuf, drained]);
      }
      if (st.msgBuf.length >= 4) {
        const msgLen = st.msgBuf.readUInt32BE(0);
        if (msgLen > 64 * 1024 * 1024) throw new Error('Message frame exceeds 64MB limit');
        if (st.msgBuf.length >= 4 + msgLen) {
          const msg = st.msgBuf.subarray(4, 4 + msgLen).toString('utf8');
          st.msgBuf = Buffer.from(st.msgBuf.subarray(4 + msgLen));
          return msg;
        }
      }
      if (st.closed) return '';
      let waitMs = 0;
      if (deadline > 0) {
        waitMs = deadline - Date.now();
        if (waitMs <= 0) return '';
      }
      await waitSocketData(st, waitMs);
    }
  },

  async tcp_close({ id }) {
    if (tcpSockets.has(id)) {
      const st = tcpSockets.get(id);
      st.closed = true;
      try { st.sock.destroy(); } catch {}
      tcpSockets.delete(id);
    } else if (tcpServers.has(id)) {
      const srv = tcpServers.get(id);
      try { srv.server.close(); } catch {}
      tcpServers.delete(id);
    }
    return true;
  },

  async get_port({ id }) {
    if (tcpServers.has(id)) return tcpServers.get(id).port;
    if (udpSockets.has(id)) return udpSockets.get(id).port;
    if (remoteServers.has(id)) return remoteServers.get(id).port;
    if (liveGames.has(id)) return liveGames.get(id).port;
    return 0;
  },

  async udp_bind({ host, port }) {
    const sock = dgram.createSocket('udp4');
    const id = nextHandle++;
    const st = { id, sock, packets: [], waiters: [], port: 0 };
    udpSockets.set(id, st);
    sock.on('message', (msg, rinfo) => {
      const pkt = { data: msg.toString('utf8'), peer: `${rinfo.address}:${rinfo.port}` };
      if (st.waiters.length > 0) {
        st.waiters.shift()(pkt);
      } else {
        st.packets.push(pkt);
      }
    });
    await new Promise((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(Number(port) || 0, host || '0.0.0.0', () => {
        st.port = sock.address().port;
        resolve();
      });
    });
    return { id, port: st.port };
  },

  async udp_send({ sockId, host, port, data }) {
    const st = udpSockets.get(sockId);
    if (!st) return -1;
    const buf = Buffer.from(String(data), 'utf8');
    await new Promise((resolve, reject) => {
      st.sock.send(buf, Number(port), host || '127.0.0.1', (err) => (err ? reject(err) : resolve()));
    });
    return buf.length;
  },

  async udp_recv({ sockId, timeoutMs }) {
    const st = udpSockets.get(sockId);
    if (!st) return { data: '', peer: '' };
    if (st.packets.length > 0) {
      const p = st.packets.shift();
      lastUdpPeer = p.peer;
      return p;
    }
    return new Promise((resolve) => {
      let timer = null;
      const done = (pkt) => {
        if (timer) clearTimeout(timer);
        const idx = st.waiters.indexOf(done);
        if (idx >= 0) st.waiters.splice(idx, 1);
        if (pkt) lastUdpPeer = pkt.peer;
        resolve(pkt || { data: '', peer: '' });
      };
      st.waiters.push(done);
      const t = Number(timeoutMs) || 0;
      if (t > 0) timer = setTimeout(() => done(null), t);
    });
  },

  async udp_last_peer() {
    return lastUdpPeer;
  },

  async udp_close({ sockId }) {
    const st = udpSockets.get(sockId);
    if (st) {
      try { st.sock.close(); } catch {}
      udpSockets.delete(sockId);
    }
    return true;
  },

  async http_request({ method, url, body, headers }) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(String(url));
      const lib = parsed.protocol === 'https:' ? https : http;
      const req = lib.request(parsed, {
        method: String(method || 'GET').toUpperCase(),
        headers: headers || {},
        timeout: 15000,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      });
      req.on('timeout', () => { req.destroy(new Error('HTTP request timeout')); });
      req.on('error', reject);
      if (body !== undefined && body !== null && body !== '' && method !== 'GET' && method !== 'HEAD') {
        req.write(String(body));
      }
      req.end();
    });
  },

  async resolve({ hostname }) {
    const res = await dns.promises.lookup(String(hostname));
    return res.address;
  },

  async ping_tcp({ host, port, timeoutMs }) {
    const t0 = performance.now();
    return new Promise((resolve) => {
      const sock = net.createConnection({ host: String(host), port: Number(port) });
      let done = false;
      const timer = setTimeout(() => {
        if (!done) { done = true; sock.destroy(); resolve(-1.0); }
      }, Number(timeoutMs) > 0 ? Number(timeoutMs) : 2000);
      sock.once('connect', () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          const dt = performance.now() - t0;
          sock.destroy();
          resolve(Number(dt.toFixed(3)));
        }
      });
      sock.once('error', () => {
        if (!done) { done = true; clearTimeout(timer); resolve(-1.0); }
      });
    });
  },

  // --------------------------------------------------------------------------
  // REMOTE RPC SERVER & CLIENT
  // --------------------------------------------------------------------------
  async remote_serve({ host, port, secret }) {
    if (typeof secret !== 'string' || secret.length < 8) {
      throw new Error('remote.serve requires a shared secret of at least 8 characters');
    }
    const srvId = nextHandle++;
    const state = {
      id: srvId,
      secret: String(secret),
      port: 0,
      pendingQueue: [],
      pendingWaiters: [],
      pendingReplies: new Map(), // reqId -> { sock, resolve }
      seenNonces: new Map(),
      reqCounter: 1,
      server: null,
    };

    const server = net.createServer((sock) => {
      sock.setNoDelay(true);
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (buf.length >= 4) {
          const msgLen = buf.readUInt32BE(0);
          if (msgLen > 32 * 1024 * 1024) { sock.destroy(); return; }
          if (buf.length < 4 + msgLen) break;
          const raw = buf.subarray(4, 4 + msgLen).toString('utf8');
          buf = Buffer.from(buf.subarray(4 + msgLen));

          let reqObj = null;
          try { reqObj = JSON.parse(raw); } catch {
            sendFrame(sock, { ok: false, error: 'Invalid JSON frame' });
            continue;
          }

          const { kind, action, payload, ts, nonce, hmac } = reqObj || {};
          const age = Math.abs(Date.now() - Number(ts));
          if (!nonce || !hmac || Number.isNaN(age) || age > 30000) {
            sendFrame(sock, { ok: false, error: 'Unauthorized: expired or missing signature' });
            continue;
          }
          cleanupNonces(state);
          if (state.seenNonces.has(nonce)) {
            sendFrame(sock, { ok: false, error: 'Unauthorized: replayed nonce' });
            continue;
          }
          const sigInput = `${kind || ''}|${action || ''}|${payload || ''}|${ts}|${nonce}`;
          const expected = hmacSign(state.secret, sigInput);
          if (!timingSafeEqualHex(String(hmac), expected)) {
            sendFrame(sock, { ok: false, error: 'Unauthorized: invalid HMAC signature' });
            continue;
          }
          state.seenNonces.set(nonce, Date.now());

          // Built-in instant ping handled without main-thread poll delay
          if (kind === 'ping') {
            sendFrame(sock, { ok: true, data: 'pong' });
            continue;
          }
          if (kind === 'sys_info') {
            sendFrame(sock, {
              ok: true,
              data: JSON.stringify({
                hostname: os.hostname(),
                platform: os.platform(),
                arch: os.arch(),
                cpus: os.cpus().length,
                ramTotalMb: Math.round(os.totalmem() / 1048576),
                ramFreeMb: Math.round(os.freemem() / 1048576),
                uptimeSec: Math.round(os.uptime()),
              }),
            });
            continue;
          }

          const reqId = state.reqCounter++;
          const item = { reqId, kind, action: String(action || ''), payload: String(payload || '') };
          state.pendingReplies.set(reqId, sock);
          if (state.pendingWaiters.length > 0) {
            state.pendingWaiters.shift()(item);
          } else {
            state.pendingQueue.push(item);
          }
        }
      });
    });

    state.server = server;
    remoteServers.set(srvId, state);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(port) || 0, host || '127.0.0.1', () => {
        state.port = server.address().port;
        resolve();
      });
    });
    return { id: srvId, port: state.port };
  },

  async remote_take_pending({ srvId, timeoutMs }) {
    const state = remoteServers.get(srvId);
    if (!state) return [];
    if (state.pendingQueue.length > 0) {
      const batch = state.pendingQueue.slice();
      state.pendingQueue.length = 0;
      return batch;
    }
    const t = Number(timeoutMs) || 0;
    if (t <= 0) return [];
    return new Promise((resolve) => {
      let timer = null;
      const done = (item) => {
        if (timer) clearTimeout(timer);
        const idx = state.pendingWaiters.indexOf(done);
        if (idx >= 0) state.pendingWaiters.splice(idx, 1);
        if (!item) { resolve([]); return; }
        const batch = [item, ...state.pendingQueue];
        state.pendingQueue.length = 0;
        resolve(batch);
      };
      state.pendingWaiters.push(done);
      timer = setTimeout(() => done(null), t);
    });
  },

  async remote_send_reply({ srvId, reqId, ok, data, error }) {
    const state = remoteServers.get(srvId);
    if (!state) return false;
    const sock = state.pendingReplies.get(reqId);
    state.pendingReplies.delete(reqId);
    if (!sock || sock.destroyed) return false;
    sendFrame(sock, { ok: Boolean(ok), data: data !== undefined ? String(data) : '', error: error || '' });
    return true;
  },

  async remote_stop({ srvId }) {
    const state = remoteServers.get(srvId);
    if (state) {
      try { state.server.close(); } catch {}
      remoteServers.delete(srvId);
    }
    return true;
  },

  async remote_request({ sockId, secret, kind, action, payload, timeoutMs }) {
    const st = tcpSockets.get(sockId);
    if (!st || st.closed) return { ok: false, error: 'Connection closed' };
    const ts = Date.now();
    const nonce = crypto.randomBytes(12).toString('hex');
    const aStr = String(action || '');
    const pStr = String(payload || '');
    const kStr = String(kind || 'action');
    const hmac = hmacSign(String(secret), `${kStr}|${aStr}|${pStr}|${ts}|${nonce}`);
    const frameBody = Buffer.from(JSON.stringify({ kind: kStr, action: aStr, payload: pStr, ts, nonce, hmac }), 'utf8');
    const frame = Buffer.allocUnsafe(4 + frameBody.length);
    frame.writeUInt32BE(frameBody.length, 0);
    frameBody.copy(frame, 4);
    await new Promise((resolve, reject) => {
      st.sock.write(frame, (err) => (err ? reject(err) : resolve()));
    });
    const respRaw = await handlers.tcp_recv_msg({ sockId, timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 10000 });
    if (!respRaw) return { ok: false, error: 'Remote response timeout' };
    try { return JSON.parse(respRaw); } catch { return { ok: false, error: 'Malformed remote response' }; }
  },

  // --------------------------------------------------------------------------
  // LIVE 2D GAME VIEWER
  // --------------------------------------------------------------------------
  async game_open_live({ title, width, height, port }) {
    const id = nextHandle++;
    const frameLen = width * height * 4;
    const state = {
      id,
      frame: Buffer.alloc(frameLen, 0),
      events: [],
      port: 0,
      server: null,
    };
    const html = buildGameViewerHtml(title, width, height);
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && req.url === '/frame') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(state.frame);
        return;
      }
      if (req.method === 'POST' && req.url === '/input') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try { state.events.push(JSON.parse(body)); } catch {}
          res.writeHead(204);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    state.server = server;
    liveGames.set(id, state);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(port) || 0, '127.0.0.1', () => {
        state.port = server.address().port;
        resolve();
      });
    });
    return { id, port: state.port };
  },

  async game_push_frame({ id, rgbaB64 }) {
    const state = liveGames.get(id);
    if (!state) return [];
    if (rgbaB64) {
      const buf = Buffer.from(rgbaB64, 'base64');
      buf.copy(state.frame, 0, 0, Math.min(buf.length, state.frame.length));
    }
    const evs = state.events.slice();
    state.events.length = 0;
    return evs;
  },

  async game_close_live({ id }) {
    const state = liveGames.get(id);
    if (state) {
      try { state.server.close(); } catch {}
      liveGames.delete(id);
    }
    return true;
  },
};

parentPort.on('message', async (msg) => {
  try {
    const fn = handlers[msg.op];
    if (!fn) {
      replyErr(`Unknown I/O op '${msg.op}'`);
      return;
    }
    const res = await fn(msg.args || {});
    replyOk(res);
  } catch (err) {
    replyErr(err && err.message ? err.message : String(err));
  }
});
