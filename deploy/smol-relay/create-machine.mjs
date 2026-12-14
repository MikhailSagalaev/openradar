#!/usr/bin/env node
// Creates the cloud machine of the outbound relay and writes what the bridge needs. Node 20+.
//   SMOL_KEY=smk_... node create-machine.mjs [--allow t.me,api.example.com] [--env-out bridge.env] [--replace]
//   SMOL_KEY=smk_... node create-machine.mjs --delete
// The key stays here: the bridge gets only the machine's port link and a secret of its own.
import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.SMOL_API_URL ?? 'https://api.smolmachines.com/v1';
const key = process.env.SMOL_KEY;
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const LABEL = 'project=openradar';
const GUEST_PORT = 8080;

async function request(method, path, body, contentType = 'application/json') {
  if (!key) throw new Error('SMOL_KEY is not set');
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': contentType, accept: 'application/json, application/problem+json' },
    ...(body === undefined ? {} : { body }),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { status: response.status, ok: response.ok, text, parsed };
}

async function call(method, path, body, contentType) {
  const result = await request(method, path, body, contentType);
  if (!result.ok) throw new Error(`${method} ${path}: HTTP ${result.status} — ${result.text.slice(0, 300)}`);
  return result.parsed;
}

const mine = async () => {
  const found = await call('GET', `/machines?label=${LABEL}`);
  return Array.isArray(found) ? found : (found?.machines ?? []);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 180_000) {
  const started = Date.now();
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() - started > ms) throw new Error(`${what}: not ready in ${Math.round(ms / 1000)} s`);
    await sleep(3_000);
  }
}

if (args.includes('--delete')) {
  for (const machine of await mine()) {
    await call('DELETE', `/machines/${machine.id}`);
    console.log(`deleted ${machine.id}`);
  }
  process.exit(0);
}

const existing = await mine();
if (existing.length > 0 && !args.includes('--replace')) {
  console.error(`the relay machine exists already: ${existing.map((machine) => machine.id).join(', ')} (pass --replace to recreate it)`);
  process.exit(1);
}
for (const machine of existing) await call('DELETE', `/machines/${machine.id}`);

const secret = randomBytes(18).toString('hex');
/** Empty: the relay reaches any public host. Private addresses are refused by the tunnel either way. */
const allow = (option('--allow') ?? process.env.RELAY_ALLOW ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
const machine = await call('POST', '/machines', JSON.stringify({
  name: 'openradar-relay',
  labels: { project: 'openradar', role: 'relay' },
  source: { type: 'image', reference: 'docker.io/library/node:22-alpine' },
  // The workload waits for its script: the file is uploaded right after the machine is up.
  command: ['sh', '-c', 'while [ ! -s /opt/tunnel-server.mjs ]; do sleep 1; done; exec node /opt/tunnel-server.mjs'],
  env: { RELAY_SECRET: secret, ...(allow.length ? { RELAY_ALLOW: allow.join(',') } : {}), PORT: String(GUEST_PORT) },
  ports: [{ port: GUEST_PORT }],
  resources: { cpus: 1, memoryMb: 256 },
  // Idle: the machine is checkpointed and wakes on its next request. A stopped machine bills no compute.
  idleAction: 'pause',
  start: true,
}));
const id = machine.id;
console.log(`created ${id}`);

// Not the record's `ready`: a machine whose workload waits for its file never reports it.
// It is up once it runs a command.
await until('the machine', async () => (await request('POST', `/machines/${id}/exec`, JSON.stringify({ command: ['true'] }))).ok);
console.log('up');
await call('PUT', `/machines/${id}/files/opt/tunnel-server.mjs`, readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tunnel-server.mjs')), 'application/octet-stream');
await until('the tunnel', async () => (await request('GET', `/machines/${id}/connect/${GUEST_PORT}/health`)).status === 200);
console.log('the tunnel answers inside the machine');

const links = await until('the port link', async () => (await call('POST', `/machines/${id}/port-links`)).urls?.[String(GUEST_PORT)]);
console.log(`port link ${new URL(links).host}`);

const settings = `TUNNEL_URL=${links}/tunnel\nRELAY_SECRET=${secret}\n`;
const out = option('--env-out');
if (out) {
  writeFileSync(out, settings, { mode: 0o600 });
  chmodSync(out, 0o600);
  console.log(`wrote ${out} (TUNNEL_URL and RELAY_SECRET)`);
} else {
  process.stdout.write(`\nbridge.env:\n${settings}`);
}
console.log(`\nthe bridge:  docker compose up -d   in deploy/smol-relay, with bridge.env and RELAY_BIND`);
console.log(`the app:      RADAR_PROXY_URL=http://<RELAY_BIND>:9180[, <a spare proxy>] and RADAR_PROXY_FALLBACK=true`);
