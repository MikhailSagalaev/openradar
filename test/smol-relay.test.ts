import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

/**
 * The outbound relay of deploy/smol-relay, both ends on this machine and nothing beyond the
 * loopback: the tunnel that runs in the cloud machine, the bridge that runs next to the app,
 * and a target behind them.
 */
const relay = fileURLToPath(new URL('../deploy/smol-relay/', import.meta.url));
const SECRET = 'relay-test-secret';

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The script as its own process; it is up once it says so. */
function start(script: string, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(relay, script)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${script} did not start: ${output}`));
    }, 15_000);
    (child.stdout as NodeJS.ReadableStream).on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('listening') || output.includes('relay proxy on')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    (child.stderr as NodeJS.ReadableStream).on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${script} exited with ${code}: ${output}`));
    });
  });
}

/**
 * One whole HTTP message from a socket: the head, and the body when the head gives its length.
 * A large answer comes in many pieces, so "the first piece" is not an answer.
 */
const message = (socket: Socket) => new Promise<string>((resolve, reject) => {
  let text = '';
  const done = () => {
    socket.off('data', onData);
    socket.off('end', onEnd);
    socket.off('error', onError);
  };
  const onData = (chunk: Buffer) => {
    text += chunk.toString('latin1');
    const end = text.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/content-length:\s*(\d+)/i.exec(text.slice(0, end))?.[1] ?? 0);
    if (text.length < end + 4 + length) return;
    done();
    resolve(text);
  };
  const onEnd = () => {
    done();
    resolve(text);
  };
  const onError = (error: Error) => {
    done();
    reject(error);
  };
  socket.on('data', onData);
  socket.on('end', onEnd);
  socket.on('error', onError);
});

describe.skipIf(typeof WebSocket === 'undefined')('the outbound relay', () => {
  let target: Server;
  let targetPort = 0;
  let tunnelPort = 0;
  let bridgePort = 0;
  let strangerPort = 0;
  let openPort = 0;
  let children: ChildProcess[] = [];
  let agent: ProxyAgent;
  let connections = 0;
  /** Bytes of which every eighth carries its own offset: a lost or reordered frame shows in the sum. */
  const pattern = (bytes: number) => {
    const body = Buffer.alloc(bytes);
    for (let at = 0; at < bytes; at += 8) body.writeUInt32BE(at, at);
    return body;
  };
  const checksum = (body: Buffer) => {
    let sum = 0;
    for (let at = 0; at < body.length; at += 8) sum = (sum + body.readUInt32BE(at)) % 1_000_003;
    return sum;
  };
  /** A client of the bridge speaking by hand: `CONNECT`, and the tunnel is left open on the socket. */
  const connectThrough = (port: number, address: string) => new Promise<{ head: string; socket: Socket }>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`CONNECT ${address} HTTP/1.1\r\nhost: ${address}\r\n\r\n`));
    // A refused bridge closes the socket behind its answer, and Windows resets it instead of ending it.
    socket.on('error', () => {});
    message(socket).then((text) => resolve({ head: text.split('\r\n')[0] ?? '', socket }), reject);
  });
  const status = async (port: number, url: string) => {
    const proxy = new ProxyAgent(`http://127.0.0.1:${port}`);
    try {
      return (await undiciFetch(url, { dispatcher: proxy })).status;
    } finally {
      await proxy.close();
    }
  };

  beforeAll(async () => {
    target = createServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        const body = Buffer.concat(chunks);
        if (incoming.url?.startsWith('/big')) {
          response.end(pattern(Number(new URL(incoming.url, 'http://target').searchParams.get('bytes'))));
          return;
        }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ method: incoming.method, url: incoming.url, bytes: body.length, sum: checksum(body) }));
      });
    });
    target.on('connection', () => connections++);
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    targetPort = (target.address() as AddressInfo).port;
    tunnelPort = await freePort();
    bridgePort = await freePort();
    strangerPort = await freePort();
    const openTunnelPort = await freePort();
    openPort = await freePort();
    children.push(await start('tunnel-server.mjs', { RELAY_SECRET: SECRET, RELAY_ALLOW: '127.0.0.1', PORT: String(tunnelPort), RELAY_HOST: '127.0.0.1' }));
    children.push(await start('bridge.mjs', { RELAY_PORT: String(bridgePort), RELAY_HOST: '127.0.0.1', TUNNEL_URL: `ws://127.0.0.1:${tunnelPort}/tunnel`, RELAY_SECRET: SECRET }));
    children.push(await start('bridge.mjs', { RELAY_PORT: String(strangerPort), RELAY_HOST: '127.0.0.1', TUNNEL_URL: `ws://127.0.0.1:${tunnelPort}/tunnel`, RELAY_SECRET: 'another-secret' }));
    // The default of a real machine: no list of hosts, and no way into a private network.
    children.push(await start('tunnel-server.mjs', { RELAY_SECRET: SECRET, PORT: String(openTunnelPort), RELAY_HOST: '127.0.0.1' }));
    children.push(await start('bridge.mjs', { RELAY_PORT: String(openPort), RELAY_HOST: '127.0.0.1', TUNNEL_URL: `ws://127.0.0.1:${openTunnelPort}/tunnel`, RELAY_SECRET: SECRET }));
    agent = new ProxyAgent(`http://127.0.0.1:${bridgePort}`);
  });

  afterAll(async () => {
    for (const child of children) child.kill();
    await agent?.close();
    await new Promise((resolve) => target?.close(resolve));
  });

  // A plain http:// address reaches an HTTP proxy as an absolute-form request.
  it('carries a plain request to the target and the answer back', async () => {
    const response = await undiciFetch(`http://127.0.0.1:${targetPort}/vacancies?page=2`, { dispatcher: agent });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ method: 'GET', url: '/vacancies?page=2', bytes: 0, sum: 0 });
  });

  it('carries a body up without losing a byte', async () => {
    const body = pattern(400_000);
    const response = await undiciFetch(`http://127.0.0.1:${targetPort}/leads`, { method: 'POST', body, dispatcher: agent });
    expect(await response.json()).toEqual({ method: 'POST', url: '/leads', bytes: body.length, sum: checksum(body) });
  });

  // The first version held the stream after its first megabyte: it paused the target when the
  // WebSocket had no room and never resumed it. Ten megabytes took two minutes instead of two seconds.
  it('carries a large answer down without losing or reordering a byte', async () => {
    const expected = pattern(3_000_000);
    const response = await undiciFetch(`http://127.0.0.1:${targetPort}/big?bytes=${expected.length}`, { dispatcher: agent });
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.length).toBe(expected.length);
    expect(checksum(body)).toBe(checksum(expected));
  });

  // What the app really does: https through CONNECT, a connection kept for the requests that follow.
  it('opens a tunnel with CONNECT and keeps it for the requests that follow', async () => {
    const before = connections;
    const { head, socket } = await connectThrough(bridgePort, `127.0.0.1:${targetPort}`);
    expect(head).toBe('HTTP/1.1 200 Connection Established');
    const first = message(socket);
    socket.write(`GET /one HTTP/1.1\r\nhost: 127.0.0.1:${targetPort}\r\n\r\n`);
    expect(await first).toContain('"url":"/one"');
    const second = message(socket);
    socket.write(`GET /two HTTP/1.1\r\nhost: 127.0.0.1:${targetPort}\r\nconnection: close\r\n\r\n`);
    expect(await second).toContain('"url":"/two"');
    expect(connections - before).toBe(1);
  });

  it('refuses a host outside the allow-list before it is contacted', async () => {
    const before = connections;
    expect(await status(bridgePort, `http://localhost:${targetPort}/sneak`)).toBe(502);
    expect((await connectThrough(bridgePort, `localhost:${targetPort}`)).head).toBe('HTTP/1.1 502 Bad Gateway');
    expect(connections).toBe(before);
  });

  // Without a list the relay reaches any public host, and never the network it stands in.
  // (The address is judged once the connection is made: nothing reaches the target before that.)
  it('without an allow-list refuses a private address before it is contacted', async () => {
    const before = connections;
    expect(await status(openPort, `http://127.0.0.1:${targetPort}/inside`)).toBe(502);
    expect((await connectThrough(openPort, `127.0.0.1:${targetPort}`)).head).toBe('HTTP/1.1 502 Bad Gateway');
    expect(connections).toBe(before);
  });

  it('refuses a bridge that does not know the secret', async () => {
    expect(await status(strangerPort, `http://127.0.0.1:${targetPort}/hello`)).toBe(502);
    expect((await connectThrough(strangerPort, `127.0.0.1:${targetPort}`)).head).toBe('HTTP/1.1 502 Bad Gateway');
  });

  it('answers the tunnel itself only to the secret', async () => {
    const handshake = (secret: string) => new Promise<string>((resolve, reject) => {
      const socket = connect(tunnelPort, '127.0.0.1', () => {
        socket.write(`GET /tunnel HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\nx-relay-secret: ${secret}\r\n\r\n`);
      });
      socket.on('data', (chunk: Buffer) => {
        resolve(chunk.toString().split('\r\n')[0] ?? '');
        socket.destroy();
      });
      socket.on('end', () => resolve(''));
      socket.on('error', reject);
    });
    expect(await handshake('wrong')).toBe('HTTP/1.1 401 Unauthorized');
    expect(await handshake(SECRET)).toMatch(/^HTTP\/1\.1 101/);
  });
});
