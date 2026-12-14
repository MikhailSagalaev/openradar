// The end of the outbound relay that runs next to the app: an HTTP proxy whose every connection
// is one WebSocket to the cloud machine. Node 22+ (its built-in WebSocket), nothing else.
// Point RADAR_PROXY_URL of the app at it.
//   RELAY_PORT=9180 RELAY_HOST=0.0.0.0 TUNNEL_URL=https://…/tunnel RELAY_SECRET=... node bridge.mjs
// TUNNEL_HEADERS (JSON) adds headers to the WebSocket request when the tunnel URL asks for them.
import { createServer } from 'node:http';

const { TUNNEL_URL, RELAY_SECRET } = process.env;
const PORT = Number(process.env.RELAY_PORT ?? 9180);
const HOST = process.env.RELAY_HOST ?? '0.0.0.0';
const HEADERS = process.env.TUNNEL_HEADERS ? JSON.parse(process.env.TUNNEL_HEADERS) : {};
/** How long the cloud may take to open one connection before the client is told it failed. */
const OPEN_MS = Number(process.env.RELAY_OPEN_MS ?? 20_000);
/** Headers about this hop alone: the target gets the request without them. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'proxy-authenticate']);
if (!TUNNEL_URL || !RELAY_SECRET) {
  console.error('TUNNEL_URL and RELAY_SECRET are required');
  process.exit(1);
}

const refuse = (client, status, text) => client.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
const close = (ws) => {
  try {
    ws.close();
  } catch {
    // Still connecting: there is nothing to close yet.
  }
};
const bufferOf = (data, write) => {
  if (Buffer.isBuffer(data)) write(data);
  else if (ArrayBuffer.isView(data)) write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  else if (data instanceof ArrayBuffer) write(Buffer.from(data));
  else void data.arrayBuffer().then((buffer) => write(Buffer.from(buffer)));
};

/**
 * A WebSocket to the cloud that becomes a TCP connection to `host:port`: the first message names
 * the target, the cloud answers whether it opened it, then binary frames are the stream.
 */
function openTunnel(host, port, failed) {
  const ws = new WebSocket(TUNNEL_URL, { headers: { ...HEADERS, 'x-relay-secret': RELAY_SECRET } });
  ws.binaryType = 'arraybuffer';
  const tunnel = { ws, open: false, onOpen: undefined, onData: undefined, onClose: undefined };
  // One answer per failure: a refused tunnel is closed, and closing it reports an error again.
  const fail = (status, text) => {
    if (tunnel.open || tunnel.refused) return;
    tunnel.refused = true;
    failed(status, text);
  };
  const timer = setTimeout(() => {
    fail(504, 'Gateway Timeout');
    close(ws);
  }, OPEN_MS);
  ws.onopen = () => ws.send(JSON.stringify({ host, port }));
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        message = {};
      }
      if (!message.open) {
        fail(502, 'Bad Gateway');
        close(ws);
        return;
      }
      tunnel.open = true;
      clearTimeout(timer);
      tunnel.onOpen?.(ws);
      return;
    }
    if (tunnel.open) bufferOf(event.data, (buffer) => tunnel.onData?.(buffer));
  };
  ws.onerror = () => fail(502, 'Bad Gateway');
  ws.onclose = () => {
    clearTimeout(timer);
    tunnel.onClose?.();
  };
  return tunnel;
}

const target = (url, fallbackPort) => {
  const at = url.lastIndexOf(':');
  const port = Number(url.slice(at + 1) || fallbackPort);
  return { host: url.slice(0, at).replace(/^\[|\]$/g, ''), port };
};

const server = createServer((request, response) => {
  // A plain http:// address comes as an absolute-form request. The relay is a tunnel, so the
  // request is rewritten to the form the target speaks and the target's answer goes back as it is.
  let url;
  try {
    url = new URL(request.url);
  } catch {
    response.writeHead(400);
    response.end('an absolute http:// address is expected here');
    return;
  }
  if (url.protocol !== 'http:') {
    response.writeHead(400);
    response.end('https:// goes through CONNECT');
    return;
  }
  const socket = request.socket;
  const tunnel = openTunnel(url.hostname, Number(url.port || 80), (status, text) => {
    response.writeHead(status);
    response.end(text);
  });
  tunnel.onOpen = (ws) => {
    let head = `${request.method} ${url.pathname || '/'}${url.search} HTTP/1.1\r\nhost: ${url.host}\r\nconnection: close\r\n`;
    for (const [name, value] of Object.entries(request.headers)) {
      if (!HOP_BY_HOP.has(name) && name !== 'host') head += `${name}: ${Array.isArray(value) ? value.join(', ') : value}\r\n`;
    }
    ws.send(Buffer.from(`${head}\r\n`));
    request.on('data', (chunk) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
    });
  };
  tunnel.onData = (buffer) => socket.write(buffer);
  // `end`, not `destroy`: the last of the answer may still be on its way to the client. A refused
  // tunnel never opened: its answer is the proxy's own and ends by itself.
  tunnel.onClose = () => {
    if (tunnel.open) socket.end();
  };
});
server.on('connect', (request, client, head) => {
  const { host, port } = target(request.url, 443);
  if (!host || !Number.isInteger(port)) {
    refuse(client, 400, 'Bad Request');
    return;
  }
  const tunnel = openTunnel(host, port, (status, text) => refuse(client, status, text));
  tunnel.onOpen = (ws) => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) ws.send(head);
  };
  tunnel.onData = (buffer) => client.write(buffer);
  // `end`, not `destroy`: the last of the stream may still be on its way to the client.
  tunnel.onClose = () => client.end();
  client.on('data', (chunk) => {
    if (tunnel.ws.readyState === WebSocket.OPEN) tunnel.ws.send(chunk);
  });
  client.on('close', () => close(tunnel.ws));
  client.on('error', () => client.destroy());
});
server.keepAliveTimeout = 120_000;
server.on('clientError', (error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
server.listen(PORT, HOST, () => console.log(`relay proxy on ${HOST}:${PORT} → ${TUNNEL_URL.replace(/[?].*/, '?…')}`));
