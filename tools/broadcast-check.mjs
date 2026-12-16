#!/usr/bin/env node
/**
 * broadcast-check: proves (or disproves) that a publish reaches every client
 * connected to every replica.
 *
 * Zero dependencies. Needs Node >= 22 (built-in WebSocket client and fetch).
 *
 *   node tools/broadcast-check.mjs \
 *     --ws ws://localhost:8080/ws \
 *     --publish http://localhost:8080/publish \
 *     --clients 50 --messages 20 --min-nodes 2
 *
 * --ws and --publish can be repeated. Clients and publishes are spread
 * round-robin over the URLs you give, so you can point it at a load balancer
 * (one URL) or straight at each replica (several URLs).
 *
 * The check relies on one part of the contract: the first frame a client gets
 * is {"type":"welcome","node":"<replica id>"}. That is how it knows which
 * replica holds which client.
 *
 * Exit code 0 = PASS, 1 = FAIL, 2 = bad usage / could not connect.
 */

import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';

const { values: opts } = parseArgs({
  options: {
    ws: { type: 'string', multiple: true, default: ['ws://localhost:8080/ws'] },
    publish: { type: 'string', multiple: true, default: ['http://localhost:8080/publish'] },
    token: { type: 'string', default: process.env.PUBLISH_TOKEN ?? 'dev-token' },
    clients: { type: 'string', default: '20' },
    messages: { type: 'string', default: '10' },
    interval: { type: 'string', default: '50' },
    timeout: { type: 'string', default: '10000' },
    'min-nodes': { type: 'string', default: '1' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  console.log(`usage: broadcast-check [--ws URL]... [--publish URL]... [--token T]
                       [--clients N] [--messages M] [--interval MS]
                       [--timeout MS] [--min-nodes K]

  --ws         WebSocket URL(s); clients are spread round-robin   (default ws://localhost:8080/ws)
  --publish    publish URL(s); publishes are spread round-robin   (default http://localhost:8080/publish)
  --token      bearer token for /publish                          (default $PUBLISH_TOKEN or dev-token)
  --clients    number of WebSocket clients to open                (default 20)
  --messages   number of messages to publish                      (default 10)
  --interval   pause between publishes, ms                        (default 50)
  --timeout    max wait for connections and for delivery, ms      (default 10000)
  --min-nodes  fail unless clients landed on at least K replicas  (default 1)`);
  process.exit(0);
}

const N_CLIENTS = toInt('clients', opts.clients);
const N_MESSAGES = toInt('messages', opts.messages);
const INTERVAL_MS = toInt('interval', opts.interval);
const TIMEOUT_MS = toInt('timeout', opts.timeout);
const MIN_NODES = toInt('min-nodes', opts['min-nodes']);
const RUN_ID = randomUUID().slice(0, 8);

const clients = [];

main().catch((err) => {
  console.error(`broadcast-check: ${err.message}`);
  closeAll();
  process.exit(2);
});

async function main() {
  console.log(`run ${RUN_ID}: ${N_CLIENTS} clients over ${opts.ws.length} ws url(s), ` +
    `${N_MESSAGES} messages over ${opts.publish.length} publish url(s)\n`);

  // 1. Connect every client and wait for its welcome frame.
  for (let i = 0; i < N_CLIENTS; i += 1) {
    clients.push(openClient(i, opts.ws[i % opts.ws.length]));
  }
  await withTimeout(Promise.all(clients.map((c) => c.ready)), TIMEOUT_MS,
    'not every client received a welcome frame in time');

  // 2. Publish, spreading over the publish URLs.
  const published = [];
  for (let seq = 0; seq < N_MESSAGES; seq += 1) {
    const url = opts.publish[seq % opts.publish.length];
    const sentAt = performance.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token}` },
        body: JSON.stringify({ data: { probe: RUN_ID, seq } }),
      });
      const body = await res.json().catch(() => ({}));
      published.push({ seq, url, sentAt, status: res.status, id: body.id, ok: res.ok && !!body.id });
    } catch (err) {
      published.push({ seq, url, sentAt, status: 0, error: err.message, ok: false });
    }
    if (INTERVAL_MS > 0) await sleep(INTERVAL_MS);
  }
  const okPublishes = published.filter((p) => p.ok);

  // 3. Wait until everyone has everything, or we time out.
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline && !allDelivered(okPublishes)) {
    await sleep(25);
  }

  // 4. Report.
  const ok = report(published, okPublishes);
  closeAll();
  process.exit(ok ? 0 : 1);
}

function openClient(index, url) {
  const client = { index, url, node: null, received: new Map(), duplicates: 0, socket: null, ready: null };
  client.ready = new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    client.socket = ws;
    ws.addEventListener('message', (event) => {
      const at = performance.now();
      let frame;
      try {
        frame = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString());
      } catch {
        return;
      }
      if (frame.type === 'welcome' && client.node === null) {
        client.node = String(frame.node ?? 'unknown');
        resolve();
      } else if (frame.type === 'message' && frame.id) {
        if (client.received.has(frame.id)) client.duplicates += 1;
        else client.received.set(frame.id, at);
      }
    });
    ws.addEventListener('error', () => reject(new Error(`client ${index} could not connect to ${url}`)));
    ws.addEventListener('close', () => {
      if (client.node === null) reject(new Error(`client ${index} closed before welcome (${url})`));
    });
  });
  return client;
}

function allDelivered(okPublishes) {
  return clients.every((c) => okPublishes.every((p) => c.received.has(p.id)));
}

function report(published, okPublishes) {
  const failures = [];

  // Clients per replica.
  const byNode = new Map();
  for (const c of clients) {
    if (!byNode.has(c.node)) byNode.set(c.node, []);
    byNode.get(c.node).push(c);
  }
  console.log('clients per replica');
  for (const [node, list] of [...byNode].sort()) {
    const expected = list.length * okPublishes.length;
    const got = list.reduce((sum, c) => sum + okPublishes.filter((p) => c.received.has(p.id)).length, 0);
    console.log(`  ${pad(node, 28)} ${pad(String(list.length), 4)} clients   ` +
      `delivered ${got}/${expected} (${pct(got, expected)})`);
  }
  if (byNode.size < MIN_NODES) {
    failures.push(`clients landed on ${byNode.size} replica(s), --min-nodes is ${MIN_NODES}`);
  }

  // Publishes.
  const failedPublishes = published.filter((p) => !p.ok);
  console.log(`\npublishes   ${okPublishes.length}/${published.length} accepted`);
  for (const p of failedPublishes) {
    console.log(`  seq ${p.seq} -> ${p.url}: ${p.error ?? `HTTP ${p.status}`}`);
  }
  if (failedPublishes.length > 0) failures.push(`${failedPublishes.length} publish(es) failed`);

  // Delivery.
  const expected = clients.length * okPublishes.length;
  const latencies = [];
  let delivered = 0;
  for (const c of clients) {
    for (const p of okPublishes) {
      const at = c.received.get(p.id);
      if (at !== undefined) {
        delivered += 1;
        latencies.push(at - p.sentAt);
      }
    }
  }
  const duplicates = clients.reduce((sum, c) => sum + c.duplicates, 0);
  console.log(`deliveries  ${delivered}/${expected} (${pct(delivered, expected)})`);
  console.log(`duplicates  ${duplicates}`);
  if (latencies.length > 0) {
    latencies.sort((a, b) => a - b);
    console.log(`latency ms  p50 ${q(latencies, 0.5)}  p95 ${q(latencies, 0.95)}  ` +
      `p99 ${q(latencies, 0.99)}  max ${q(latencies, 1)}   (publish request start -> frame received)`);
  }
  if (delivered < expected) failures.push(`${expected - delivered} delivery(ies) missing`);
  if (duplicates > 0) console.log('  note: duplicates are not a failure here, but your design doc should explain them');

  console.log(failures.length === 0 ? '\nPASS' : `\nFAIL\n  - ${failures.join('\n  - ')}`);
  return failures.length === 0;
}

function closeAll() {
  for (const c of clients) {
    try { c.socket?.close(); } catch { /* ignore */ }
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function toInt(name, raw) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`--${name} must be a non-negative integer`);
    process.exit(2);
  }
  return n;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (s, n) => s.padEnd(n);
const pct = (a, b) => (b === 0 ? 'n/a' : `${((100 * a) / b).toFixed(1)}%`);
const q = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))].toFixed(1);
