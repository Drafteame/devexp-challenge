'use strict';

/**
 * Legacy broadcast WebSocket service.
 *
 * One process, one in-memory set of clients. A message POSTed to /publish is
 * pushed to every WebSocket connected to *this* process. That is the whole
 * service, and it is exactly what breaks once you run more than one replica.
 *
 * Contract (keep it wire-compatible, see CHALLENGE.md):
 *   GET  /ws        WebSocket upgrade. Server sends a `welcome` frame, then
 *                   every broadcast as a `message` frame. Client frames are ignored.
 *   POST /publish   Body {"data": <any JSON>}, header Authorization: Bearer <token>.
 *                   202 {"id": "<uuid>", "recipients": <n>}
 *   GET  /healthz   200 {"status": "ok", "node": "<id>", "connections": <n>}
 */

const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT ?? 8080);
const NODE_ID = process.env.NODE_ID ?? os.hostname();
const PUBLISH_TOKEN = process.env.PUBLISH_TOKEN ?? 'dev-token';
const MAX_PAYLOAD_BYTES = 64 * 1024;

const clients = new Set();

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && pathname === '/healthz') {
    return sendJson(res, 200, { status: 'ok', node: NODE_ID, connections: clients.size });
  }
  if (req.method === 'POST' && pathname === '/publish') {
    return handlePublish(req, res);
  }
  return sendJson(res, 404, { error: 'not_found' });
});

async function handlePublish(req, res) {
  if (req.headers.authorization !== `Bearer ${PUBLISH_TOKEN}`) {
    return sendJson(res, 401, { error: 'unauthorized' });
  }

  let body;
  try {
    body = await readBody(req, MAX_PAYLOAD_BYTES);
  } catch (err) {
    return sendJson(res, err.status ?? 400, { error: err.code ?? 'bad_request' });
  }

  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return sendJson(res, 400, { error: 'invalid_json' });
  }
  if (parsed === null || typeof parsed !== 'object' || !('data' in parsed)) {
    return sendJson(res, 400, { error: 'missing_data' });
  }

  const envelope = {
    type: 'message',
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    data: parsed.data,
  };
  const recipients = broadcast(envelope);

  return sendJson(res, 202, { id: envelope.id, recipients });
}

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'welcome', node: NODE_ID, ts: new Date().toISOString() }));

  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
  // Broadcast-only service: anything the client sends is ignored.
});

function broadcast(envelope) {
  const frame = JSON.stringify(envelope);
  let sent = 0;
  for (const ws of clients) {
    if (ws.readyState === ws.OPEN) {
      ws.send(frame);
      sent += 1;
    }
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const tooLarge = () =>
      Object.assign(new Error('payload too large'), { status: 413, code: 'payload_too_large' });

    if (Number(req.headers['content-length'] ?? 0) > limit) {
      req.resume(); // discard the body so the 413 can still be written
      reject(tooLarge());
      return;
    }

    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on('end', () => (size > limit ? reject(tooLarge()) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

server.listen(PORT, () => {
  console.log(`legacy broadcast service "${NODE_ID}" listening on :${PORT}`);
});
