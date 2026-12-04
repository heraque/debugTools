# debugtools-mcp

An MCP server that gives AI assistants and agents a set of network diagnostic tools: DNS lookups across public resolvers, ping, traceroute, path MTU, TCP/UDP port checks, TLS version and certificate checks, HTTP requests with a timing breakdown, WebSocket and gRPC health checks, and a rate limit check.

It works with any MCP client: Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, or an agent you wrote with an MCP SDK.

```text
You:    api.example.com is slow for customers in Europe but fine for us. Can you check?
Agent:  calls dns_propagation_check, http_detailed_probe, trace_route
        → Google and Cloudflare still resolve the old IP; TLS handshake takes 900 ms
          because the request goes to the us-east origin...
```

## Where you run it matters

Every probe runs from the machine where the server is installed. The results show what *that* machine sees: its DNS resolvers, its route to the target, its public IP. Pick the location based on the question:

| Run it on | Answers questions like |
|---|---|
| Your laptop | "Can I reach this host? Is the certificate valid? What does DNS return here?" |
| A VPS or cloud VM outside your network | "What do users on the internet see? Is the origin exposed behind the CDN? Is the WAF rate limiting?" |
| A pod inside a Kubernetes cluster | "Can workloads reach this service? Does cluster DNS resolve it? What's the MTU on the overlay network?" |

You can register more than one instance in the same client, for example `net-outside` (on a VPS) and `net-inside` (in the cluster), and ask the agent to compare both views.

## Tools

| Tool | What it does | Needs |
|---|---|---|
| `dns_propagation_check` | Resolves A, AAAA, CNAME, MX, TXT or NS records against Google, Cloudflare, Quad9 and the local resolver side by side | – |
| `icmp_ping` | Packet loss and min/avg/max/mdev RTT | `ping` |
| `mtu_path_discovery` | Largest packet that gets through without fragmentation (ping with Don't Fragment + binary search) | `ping` (Linux or macOS) |
| `trace_route` | Hop list to the target | `mtr` or `traceroute` |
| `whois_domain_lookup` | Raw WHOIS record: registrar, name servers, expiry | `whois` |
| `bgp_asn_lookup` | ASN, AS name, prefix and country for an IP (Team Cymru) | – |
| `tcp_port_probe` | `open`, `closed` (RST) or `filtered` (no answer) | – |
| `udp_port_probe` | `closed` (ICMP unreachable), `open` (got a reply) or `open_or_filtered` | – |
| `tls_cipher_audit` | Which of TLS 1.0, 1.1, 1.2, 1.3 the server accepts, and the negotiated cipher for each | – |
| `ssl_certificate_check` | Subject, issuer, SANs, expiry, days remaining, chain length, whether it validates | – |
| `cdn_bypass_probe` | HTTPS request straight to an origin IP with the right SNI and Host header | – |
| `http_detailed_probe` | One request with DNS / TCP / TLS / TTFB timings, HTTP/1.1 or HTTP/2 | `curl` with HTTP/3 support for `http3` |
| `websocket_handshake_test` | Opens a ws/wss connection, sends a ping, reports handshake time and pong RTT; shows the HTTP status if the upgrade is rejected | – |
| `grpc_health_check` | Calls `grpc.health.v1.Health/Check`, with or without TLS | – |
| `http_rate_limit_stress` | Burst of up to 100 GETs; reports status codes, latency percentiles and when the first 429 appeared | – |

"–" means pure Node.js, nothing to install. The Docker image ships every binary in the list except an HTTP/3-capable curl (Alpine's curl is built without it).

All tools only observe; none of them changes anything on the target. Each tool declares MCP annotations (`readOnlyHint`, `openWorldHint`), so clients that ask for confirmation can tell them apart.

## Install

### Local, with npx (stdio)

Requires Node.js 22 or newer. The binaries in the "Needs" column must be on your `PATH` for those tools to work; macOS already has `ping`, `traceroute`, `whois` and `curl`.

**Claude Code**

```bash
claude mcp add debugtools -- npx -y debugtools-mcp
```

**Claude Desktop, Cursor, Windsurf** and other clients that use the `mcpServers` format:

```json
{
  "mcpServers": {
    "debugtools": {
      "command": "npx",
      "args": ["-y", "debugtools-mcp"]
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "debugtools": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "debugtools-mcp"]
    }
  }
}
```

### Local, with Docker (stdio)

Nothing to install besides Docker; all system tools come in the image.

```json
{
  "mcpServers": {
    "debugtools": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "ghcr.io/heraque/debugtools-mcp:latest", "--stdio"]
    }
  }
}
```

### Remote, over HTTP

Run the server on the machine whose point of view you want, then connect any client to it over the network.

```bash
docker run -d --name debugtools-mcp --restart unless-stopped \
  -p 3000:3000 \
  -e MCP_API_KEY="$(openssl rand -hex 32)" \
  ghcr.io/heraque/debugtools-mcp:latest
```

The HTTP transport refuses to start without `MCP_API_KEY`. Put TLS in front of it (Caddy, nginx, a cloud load balancer, a Kubernetes Ingress) before exposing it to the internet; the key travels in a header.

Connect a client:

```bash
claude mcp add --transport http debugtools https://mcp.example.com/mcp \
  --header "Authorization: Bearer $MCP_API_KEY"
```

```json
{
  "mcpServers": {
    "debugtools": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_KEY" }
    }
  }
}
```

From your own code, with the TypeScript SDK:

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("https://mcp.example.com/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${process.env.MCP_API_KEY}` } }
  })
);

const result = await client.callTool({
  name: "tcp_port_probe",
  arguments: { ip: "203.0.113.10", port: 443 }
});
console.log(result.content[0].text);
```

Python works the same way with `mcp.client.streamable_http.streamablehttp_client`.

### Kubernetes

Manifests are in [`k8s/`](k8s/):

```bash
kubectl create secret generic debugtools-mcp-secret --from-literal=api-key="$(openssl rand -hex 32)"
kubectl apply -f k8s/deployment.yaml -f k8s/service.yaml
```

The Deployment runs as UID 1000 with a read-only root filesystem, all capabilities dropped and a `/healthz` probe. The Service is a `LoadBalancer`; switch it to `ClusterIP` if only workloads in the cluster need it.

## Transports and configuration

| Endpoint | Purpose |
|---|---|
| stdio | Default when started without flags. For local clients. |
| `POST /mcp` | Streamable HTTP (current MCP spec). Stateless. |
| `GET /sse` + `POST /messages` | Legacy HTTP+SSE transport, for clients that don't speak Streamable HTTP yet. |
| `GET /healthz` | Health check, no auth. |

| Variable / flag | Default | |
|---|---|---|
| `--stdio` / `--http`, or `MCP_TRANSPORT` | `stdio` (the Docker image sets `http`) | Transport |
| `MCP_API_KEY` | – | Bearer token, required for HTTP |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | HTTP bind address |

## Security

- Hosts are validated (IPv4, IPv6, or a hostname made of letters, digits, dots and hyphens) before anything runs. Binaries are called with `execFile`, so no shell ever sees the input.
- Tool arguments are checked against JSON schemas (zod) with hard limits: at most 20 pings, 100 requests and 20 parallel connections in the rate limit check, 15 s timeouts.
- The HTTP transport requires a bearer token, compared in constant time.
- This is a network probe. Anyone with the key can make the server connect to any address it can reach, including private ranges and cloud metadata endpoints. Run it on a host whose network position you are comfortable exposing to whoever holds the key, and don't share the key with untrusted agents.
- Only run `http_rate_limit_stress` and `cdn_bypass_probe` against systems you own or are allowed to test.
- TLS checks skip certificate validation on purpose (to inspect broken setups). `ssl_certificate_check` reports separately whether the chain is trusted.

Vulnerability reports: see [SECURITY.md](../SECURITY.md).

## Development

```bash
npm install
npm test
npm run dev                                   # HTTP on :3000, needs MCP_API_KEY
npx @modelcontextprotocol/inspector npx tsx src/index.ts   # try tools in the browser
```

## License

MIT
