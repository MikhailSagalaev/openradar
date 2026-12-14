// The end of the outbound relay that runs in the cloud machine: a WebSocket that becomes a TCP
// connection. Node built-ins only. Listens on 0.0.0.0:8080 (the published port), lets a
// WebSocket through only with the shared secret, and opens one outbound TCP connection per
// WebSocket. The cloud's own bridge forwards a WebSocket upgrade to the published port.
//   RELAY_SECRET=... [RELAY_ALLOW=t.me,api.example.com] [PORT=8080 RELAY_HOST=0.0.0.0] node tunnel-server.mjs
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';

const SECRET = process.env.RELAY_SECRET ?? '';
const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.RELAY_HOST ?? '0.0.0.0';
/**
 * Hosts the relay may reach (`*.example.com` for a domain and its subdomains). Empty, the
 * default: any public host. In a cloud the relay must never be a door to the machine's own
 * network or to its metadata service: without a list, a name whose every address is not
 * public is refused before any connection is made.
 */
const ALLOW = new Set((process.env.RELAY_ALLOW ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));

const allowed = (host) => ALLOW.size === 0
  || ALLOW.has(host.toLowerCase())
  || [...ALLOW].some((entry) => entry.startsWith('*.') && host.toLowerCase().endsWith(entry.slice(1)));

function privateV4(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || b === 0))
    || (a === 198 && (b === 18 || b === 19))
    || a >= 224;
}

/** Loopback, private, link-local (the metadata service of every cloud) and the like. */
function privateAddress(address = '') {
  const text = address.toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(text)) return privateV4(text);
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) return privateV4(dotted[1]);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(text);
  if (mapped) {
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return privateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return text === '::' || text === '::1' || /^f[cd]/.test(text) || /^fe[89ab]/.test(text);
}

function frame(opcode, payload) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return length ? Buffer.concat([header, payload]) : header;
}

/**
 * One WebSocket is one TCP connection. The first message names the target as JSON
 * `{"host","port"}`; the answer is `{"open":true}` or `{"open":false,"reason"}`; after that
 * every binary frame is a piece of the stream, in both directions.
 */
class Tunnel {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.parts = [];
    this.message = 0;
    this.target = undefined;
    socket.setNoDelay(true);
    socket.on('data', (chunk) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.parse();
    });
    // Flow control both ways: the side that reads waits until the side that writes has room again.
    socket.on('drain', () => this.target?.resume());
    socket.on('close', () => this.destroy());
    socket.on('error', () => this.destroy());
    socket.on('end', () => this.destroy());
  }

  destroy() {
    this.socket.destroy();
    this.target?.destroy();
  }

  send(opcode, payload) {
    if (!this.socket.writable) return;
    if (!this.socket.write(frame(opcode, payload))) this.target?.pause();
  }

  parse() {
    for (;;) {
      const buffer = this.buffer;
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (masked) for (let at = 0; at < payload.length; at++) payload[at] ^= buffer[offset - 4 + (at & 3)];
      // A copy, not a view: the rest of the chunk must not keep the whole TCP segment alive.
      this.buffer = Buffer.from(buffer.subarray(offset + length));
      if (opcode === 0x8) {
        this.destroy();
        return;
      }
      if (opcode === 0x9) {
        this.send(0xA, payload);
        continue;
      }
      if (opcode === 0xA) continue;
      // A message cut into frames is put together before it is read.
      if (opcode !== 0) {
        this.parts = [];
        this.message = opcode;
      }
      this.parts.push(payload);
      if (fin) {
        const whole = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
        this.parts = [];
        this.handle(whole, this.message);
        if (this.socket.destroyed) return;
      }
    }
  }

  handle(payload, opcode) {
    // After the target was named, only the stream from here on, and only once the target took the connection.
    if (this.target || this.opening) {
      if (opcode === 0x1 || !this.ready) return;
      // The stream from the app: pause the WebSocket until the target takes the bytes.
      if (!this.target.write(payload)) this.socket.pause();
      return;
    }
    if (opcode !== 0x1) {
      this.refuse('bad target');
      return;
    }
    let target;
    try {
      target = JSON.parse(payload.toString('utf8'));
    } catch {
      this.refuse('bad target');
      return;
    }
    const host = typeof target?.host === 'string' ? target.host.trim() : '';
    const port = Number(target?.port ?? 443);
    if (!host || host.length > 253 || host.includes('/') || !Number.isInteger(port) || port < 1 || port > 65_535) {
      this.refuse('bad target');
      return;
    }
    if (!allowed(host)) {
      this.refuse('host not allowed');
      return;
    }
    this.opening = true;
    void this.open(host, port);
  }

  async open(host, port) {
    let address = host;
    if (ALLOW.size === 0) {
      let resolved;
      try {
        resolved = await lookup(host, { all: true });
      } catch {
        this.refuse('name not resolved');
        return;
      }
      // Judged before the connection is made, on every address the name has: nothing reaches
      // the machine's own network or the metadata service of the cloud.
      if (!resolved.length || resolved.some((entry) => privateAddress(entry.address))) {
        this.refuse('address not allowed');
        return;
      }
      // IPv4 first: every host of a node has it, and a guest may have no route for IPv6.
      address = (resolved.find((entry) => entry.family === 4) ?? resolved[0]).address;
    }
    if (this.socket.destroyed) return;
    this.target = connect({ host: address, port });
    this.target.setNoDelay(true);
    this.target.on('connect', () => {
      this.ready = true;
      this.socket.write(frame(0x1, Buffer.from('{"open":true}')));
    });
    this.target.on('data', (chunk) => this.send(0x2, chunk));
    this.target.on('drain', () => this.socket.resume());
    this.target.on('error', () => this.destroy());
    this.target.on('close', () => this.destroy());
  }

  refuse(reason) {
    this.socket.write(frame(0x1, Buffer.from(JSON.stringify({ open: false, reason }))));
    this.socket.end();
    this.target?.destroy();
  }
}

const server = createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
    return;
  }
  response.writeHead(404);
  response.end();
});
// Above the idle timeout of the ingress in front: a pooled connection outlives it.
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.on('upgrade', (request, socket) => {
  if (!SECRET || request.url !== '/tunnel' || request.headers['x-relay-secret'] !== SECRET) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  new Tunnel(socket);
});
server.listen(PORT, HOST, () => console.log(`tunnel listening on ${PORT}, may reach ${ALLOW.size ? [...ALLOW].join(', ') : 'any public host'}`));
