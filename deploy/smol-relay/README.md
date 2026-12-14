# Outbound relay

Some services do not serve the server's region and know a Tor exit when they see one: Groq,
OpenRouter and Jev answer `403` to both. A cloud machine in the United States with an ordinary
address is let in. This is a relay through such a machine: the node leaves from the clean
address of a cloud provider instead of a Tor circuit.

It is two small programs and nothing else:

- `tunnel-server.mjs` runs in the cloud machine ([smolmachines](https://smolmachines.com)): one
  WebSocket is one TCP connection, opened only with a shared secret. It reaches any public host
  and never a private, loopback or link-local address — the metadata service of the cloud among
  them; `--allow` narrows it to a list of hosts.
- `bridge.mjs` runs next to the app: an HTTP proxy on the host, every connection a WebSocket
  to the machine. The app sees an ordinary proxy: everything that leaves through
  `RADAR_PROXY_URL` leaves from the machine's address.

## What it costs and what it gives

The machine bills while it runs: `$0.04` an hour plus a few cents of compute, about `$30` a
month; idle, it is checkpointed and wakes on its next request. A new account starts with `$100`
of credit. Measured from the production server: a new connection costs 0.8 s, a page of
Telegram comes in 1.5 s (1.2 s through Tor), 10 MB in 2.4 s, a request on a kept connection in
0.12 s. A plain virtual server abroad is cheaper for a relay that runs for years, and the bridge
does not change: point `RADAR_PROXY_URL` at it.

## Set up

```bash
cd deploy/smol-relay
SMOL_KEY=smk_… node create-machine.mjs --env-out /opt/smol-relay/bridge.env
```

The key is the one of the [console](https://smolmachines.com/console/keys); it stays on this
computer. The machine gets the secret in its environment. The bridge gets the machine's port
link and the secret in `bridge.env`: keep it outside any checkout. `--allow t.me,api.subq.ai`
restricts the relay to named hosts (`*.example.com` for a domain and its subdomains); without
it every public host is reachable, which is what `RADAR_PROXY_URL` of a node usually needs.

```bash
RELAY_BIND=172.20.0.1 RELAY_ENV_FILE=/opt/smol-relay/bridge.env docker compose up -d
```

`RELAY_BIND` is an address of the host the app's container can reach: the gateway of its
Docker network (usually the address Tor listens on), not `127.0.0.1`.

Then the app, in its `.env`, and a new container:

```bash
# The relay first; Tor (or any other proxy) as the spare: it is used only while the first one is down.
RADAR_PROXY_URL=http://172.20.0.1:9180, http://172.20.0.1:9080
RADAR_PROXY_FALLBACK=true
```

Without `RADAR_PROXY_FALLBACK` a list is shared round-robin.

## Check

```bash
curl -x http://172.20.0.1:9180 https://ipinfo.io/json                  # the machine's address
curl -x http://172.20.0.1:9180 https://api.groq.com/openai/v1/models   # 401: reached, wants a key
docker compose logs --tail 20
```

## Change and tear down

A release that changes `bridge.mjs` needs `docker compose up -d --force-recreate`: the
container reads the file it was started with. A new secret or allow-list is a new machine:
`create-machine.mjs --replace --env-out …`, then the bridge is recreated on it.

```bash
docker compose down
SMOL_KEY=smk_… node create-machine.mjs --delete        # the machine: nothing bills after it
```
