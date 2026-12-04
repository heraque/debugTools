# syntax=docker/dockerfile:1

# ---- build ----
FROM node:26-alpine3.24 AS builder
WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts

COPY scripts/ ./scripts
COPY src/ ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ---- runtime ----
FROM node:26-alpine3.24

# Binaries called by the probes:
#   bind-tools  dig, nslookup
#   iputils     ping with -M do (Don't Fragment) for MTU discovery
#   mtr, traceroute
#   whois
#   curl        HTTP/3 probe
RUN apk add --no-cache \
    bind-tools \
    ca-certificates \
    curl \
    iputils \
    mtr \
    traceroute \
    whois

LABEL org.opencontainers.image.title="debugtools-mcp" \
      org.opencontainers.image.description="MCP server for network diagnostics: DNS, ping, traceroute, MTU, ports, TLS, HTTP/1.1/2/3, WebSocket, gRPC" \
      org.opencontainers.image.source="https://github.com/heraque/debugTools" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.heraque/debugtools-mcp"

ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    PORT=3000

WORKDIR /usr/src/app
COPY --from=builder /usr/src/app/package.json ./
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/dist ./dist

# ping runs without setuid: it uses unprivileged ICMP sockets (net.ipv4.ping_group_range),
# which Docker and containerd enable by default.
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1

ENTRYPOINT ["node", "dist/index.js"]
