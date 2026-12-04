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

# Binários chamados pelas sondas:
#   bind-tools  dig, nslookup
#   iputils     ping com -M do (Don't Fragment) para descoberta de MTU
#   mtr, traceroute
#   whois
#   curl        sonda HTTP/3
RUN apk add --no-cache \
    bind-tools \
    ca-certificates \
    curl \
    iputils \
    mtr \
    traceroute \
    whois

LABEL org.opencontainers.image.title="debugtools-mcp" \
      org.opencontainers.image.description="Servidor MCP de diagnóstico de rede: DNS, ping, traceroute, MTU, portas, TLS, HTTP, WebSocket, gRPC" \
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

# O ping roda sem setuid: usa sockets ICMP sem privilégio (net.ipv4.ping_group_range),
# que Docker e containerd habilitam por padrão.
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1

ENTRYPOINT ["node", "dist/index.js"]
