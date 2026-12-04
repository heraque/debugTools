# debugTools

[![ci](https://github.com/heraque/debugTools/actions/workflows/ci.yml/badge.svg)](https://github.com/heraque/debugTools/actions/workflows/ci.yml)
[![publish](https://github.com/heraque/debugTools/actions/workflows/publish.yml/badge.svg)](https://github.com/heraque/debugTools/actions/workflows/publish.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Network troubleshooting tools for people and for AI agents. Two independent pieces:

- **[`debugtools-mcp`](mcp-server/)**: an [MCP](https://modelcontextprotocol.io) server with 15 network diagnostic tools (DNS, ping, traceroute, path MTU, TCP/UDP ports, TLS, HTTP/1.1 and HTTP/2 timings, WebSocket, gRPC health, rate limits). Plug it into Claude, Cursor, VS Code or your own agent.
- **[`debugtools`](#debugtools-image)**: a small non-root container image for `kubectl debug`, with `dig`, `curl`, `openssl`, `ss`, `mtr`, `jq` and friends. Works in pods that enforce `runAsNonRoot`.

[Leia em português](README.md)

## debugtools-mcp

```bash
# Claude Code
claude mcp add debugtools -- npx -y debugtools-mcp
```

```json
{
  "mcpServers": {
    "debugtools": { "command": "npx", "args": ["-y", "debugtools-mcp"] }
  }
}
```

Then ask things like "is the certificate on api.example.com about to expire?", "does example.com resolve the same on Google and Cloudflare?" or "is port 5432 on 10.0.3.7 filtered or closed?".

Probes run from wherever the server runs, so the same server answers different questions depending on where you put it: your laptop, a VPS outside your network (to see what internet users see), or a pod inside a cluster. It speaks stdio and Streamable HTTP, so it can run locally or remotely.

Full tool list, Docker and Kubernetes setup, HTTP transport and security notes: **[mcp-server/README.md](mcp-server/README.md)** (in Portuguese).

## debugtools image

`ghcr.io/heraque/debugtools` · Alpine 3.25 · UID/GID `10001` · `linux/amd64` and `linux/arm64`

A replacement for `nicolaka/netshoot` when the target workload requires `runAsNonRoot` or a stricter security policy.

```bash
kubectl debug pod/app-123 -n app-ns -it \
  --target=app \
  --image=ghcr.io/heraque/debugtools:latest \
  -- bash
```

Or as a standalone pod in the cluster:

```bash
kubectl apply -f k8s/debugtools-pod.yaml
kubectl exec -it pod/debugtools -- bash
```

The pod runs `sleep infinity` so it stays up without a TTY. Delete it when you're done.

### What's inside

| Area | Tools |
|---|---|
| DNS | `dig`, `nslookup` (bind-tools) |
| Connectivity | `curl`, `wget`, `nc` (netcat-openbsd), `socat`, `ping`, `mtr` |
| Sockets and routes | `ip`, `ss` (iproute2) |
| TLS | `openssl`, `ca-certificates` |
| Processes | `ps`, `top` (procps), util-linux |
| Parsing | `jq`, `yq`, `gawk`, `sed`, `grep`, `python3` |
| Shell | `bash`, coreutils, findutils, `file`, busybox-extras |

### What's not inside, on purpose

`kubectl`, `helm`, `tcpdump`, database clients, compilers. They add size and attack surface, and most read-only network debugging doesn't need them. A package gets added when there's a recurring, real troubleshooting case for it.

### Typical checks

```bash
dig +short my-service.my-ns.svc.cluster.local
curl -sv https://kubernetes.default.svc:443/healthz -k
openssl s_client -connect api.internal:443 -servername api.internal </dev/null | openssl x509 -noout -dates -issuer
ss -tlnp
ip route
mtr -rwc 5 10.0.0.1
```

### Build

```bash
docker build -t debugtools:dev .
docker run --rm debugtools:dev sh -c 'id && dig -v && openssl version && jq --version'
```

Images are published to GHCR for every GitHub release by the [`publish`](.github/workflows/publish.yml) workflow, with build provenance attestations. Check the platforms of a tag with:

```bash
docker buildx imagetools inspect ghcr.io/heraque/debugtools:latest
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

If this saved you time during an incident, a star helps other people find it.

## License

[MIT](LICENSE)
