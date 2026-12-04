# debugTools

[![ci](https://github.com/heraque/debugTools/actions/workflows/ci.yml/badge.svg)](https://github.com/heraque/debugTools/actions/workflows/ci.yml)
[![publish](https://github.com/heraque/debugTools/actions/workflows/publish.yml/badge.svg)](https://github.com/heraque/debugTools/actions/workflows/publish.yml)
[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue.svg)](LICENSE)

[Read in English](README.en.md)

Ferramentas de troubleshooting de rede para pessoas e para agentes de IA. São duas peças independentes:

- **[`debugtools-mcp`](mcp-server/)**: um servidor [MCP](https://modelcontextprotocol.io) com 15 ferramentas de diagnóstico de rede (DNS, ping, traceroute, MTU do caminho, portas TCP/UDP, TLS, tempos de HTTP/1.1 e HTTP/2, WebSocket, health check gRPC, rate limit). Funciona com Claude, Cursor, VS Code ou com o seu próprio agente.
- **[`debugtools`](#imagem-debugtools)**: uma imagem de container pequena e não-root para `kubectl debug`, com `dig`, `curl`, `openssl`, `ss`, `mtr`, `jq` e afins. Roda em pods que exigem `runAsNonRoot`.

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

Depois é só perguntar: "o certificado de api.exemplo.com.br vence quando?", "exemplo.com.br resolve igual no Google e na Cloudflare?", "a porta 5432 do 10.0.3.7 está fechada ou filtrada?".

### Onde rodar

Os testes saem da máquina onde o servidor está instalado. O resultado mostra o que *aquela* máquina enxerga: os resolvers DNS dela, a rota dela até o destino, o IP público dela. Escolha o lugar pela pergunta que você quer responder:

| Onde | Responde perguntas como |
|---|---|
| No seu notebook | "Eu alcanço esse host? O certificado é válido? O que o DNS devolve daqui?" |
| Numa VPS fora da sua rede | "O que um usuário na internet vê? A origem está exposta atrás da CDN? O WAF está limitando requisições?" |
| Num pod dentro do cluster | "Os workloads alcançam esse serviço? O DNS do cluster resolve? Qual o MTU da rede overlay?" |

Dá para registrar mais de uma instância no mesmo cliente, por exemplo `rede-fora` (na VPS) e `rede-dentro` (no cluster), e pedir para o agente comparar as duas visões.

### Docker e acesso remoto

Local via Docker, sem instalar nada além do Docker:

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

Remoto, via HTTP (Streamable HTTP em `/mcp`, SSE legado em `/sse`):

```bash
docker run -d --name debugtools-mcp --restart unless-stopped \
  -p 3000:3000 \
  -e MCP_API_KEY="$(openssl rand -hex 32)" \
  ghcr.io/heraque/debugtools-mcp:latest

claude mcp add --transport http debugtools https://mcp.exemplo.com.br/mcp \
  --header "Authorization: Bearer $MCP_API_KEY"
```

O transporte HTTP não sobe sem `MCP_API_KEY`. Coloque TLS na frente (Caddy, nginx, load balancer, Ingress) antes de expor na internet.

Lista completa de ferramentas, Kubernetes, variáveis de ambiente e notas de segurança: **[mcp-server/README.md](mcp-server/README.md)**.

## Imagem debugtools

`ghcr.io/heraque/debugtools` · Alpine 3.25 · UID/GID `10001` · `linux/amd64` e `linux/arm64`

Substitui o `nicolaka/netshoot` quando o workload alvo exige `runAsNonRoot` ou uma política de segurança mais rígida.

```bash
kubectl debug pod/app-123 -n app-ns -it \
  --target=app \
  --image=ghcr.io/heraque/debugtools:latest \
  -- bash
```

Ou como pod avulso no cluster:

```bash
kubectl apply -f k8s/debugtools-pod.yaml
kubectl exec -it pod/debugtools -- bash
```

O pod roda `sleep infinity` para continuar de pé sem TTY. Apague quando terminar.

### O que tem dentro

| Área | Ferramentas |
|---|---|
| DNS | `dig`, `nslookup` (bind-tools) |
| Conectividade | `curl`, `wget`, `nc` (netcat-openbsd), `socat`, `ping`, `mtr` |
| Sockets e rotas | `ip`, `ss` (iproute2) |
| TLS | `openssl`, `ca-certificates` |
| Processos | `ps`, `top` (procps), util-linux |
| Parsing | `jq`, `yq`, `gawk`, `sed`, `grep`, `python3` |
| Shell | `bash`, coreutils, findutils, `file`, busybox-extras |

### O que fica de fora, de propósito

`kubectl`, `helm`, `tcpdump`, clientes de banco, compiladores. Aumentam tamanho e superfície de ataque, e a maior parte do debug de rede read-only não precisa deles. Um pacote entra quando existe um caso real e recorrente de troubleshooting que justifique.

### Checagens comuns

```bash
dig +short meu-servico.meu-ns.svc.cluster.local
curl -sv https://kubernetes.default.svc:443/healthz -k
openssl s_client -connect api.interna:443 -servername api.interna </dev/null | openssl x509 -noout -dates -issuer
ss -tlnp
ip route
mtr -rwc 5 10.0.0.1
```

### Build

```bash
docker build -t debugtools:dev .
docker run --rm debugtools:dev sh -c 'id && dig -v && openssl version && jq --version'
```

As imagens são publicadas no GHCR a cada release do GitHub pelo workflow [`publish`](.github/workflows/publish.yml), com atestado de proveniência do build. Para conferir as plataformas de uma tag:

```bash
docker buildx imagetools inspect ghcr.io/heraque/debugtools:latest
```

## Contribuindo

Veja [CONTRIBUTING.md](CONTRIBUTING.md). Vulnerabilidades: [SECURITY.md](SECURITY.md).

Se isso te ajudou num incidente, uma estrela ajuda outras pessoas a encontrar o projeto.

## Licença

[MIT](LICENSE)
