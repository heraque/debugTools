# debugtools-mcp

Servidor MCP que dá a assistentes e agentes de IA um conjunto de ferramentas de diagnóstico de rede: consulta DNS em vários resolvers públicos, ping, traceroute, MTU do caminho, portas TCP/UDP, versões e certificado TLS, requisição HTTP com os tempos de cada etapa, health check de WebSocket e gRPC, e teste de rate limit.

Funciona com qualquer cliente MCP: Claude Desktop, Claude Code, Cursor, VS Code, Windsurf, ou um agente seu escrito com um SDK de MCP.

```text
Você:   o api.exemplo.com.br está lento para clientes na Europa, mas aqui está normal. Consegue ver?
Agente: chama dns_propagation_check, http_detailed_probe, trace_route
        → Google e Cloudflare ainda resolvem o IP antigo; o handshake TLS leva 900 ms
          porque a requisição vai para a origem em us-east...
```

## Onde rodar faz diferença

Todos os testes saem da máquina onde o servidor está instalado. O resultado mostra o que *aquela* máquina enxerga: os resolvers DNS dela, a rota dela até o destino, o IP público dela. Escolha o lugar pela pergunta:

| Onde | Responde perguntas como |
|---|---|
| No seu notebook | "Eu alcanço esse host? O certificado é válido? O que o DNS devolve daqui?" |
| Numa VPS ou VM fora da sua rede | "O que um usuário na internet vê? A origem está exposta atrás da CDN? O WAF está limitando requisições?" |
| Num pod dentro do cluster Kubernetes | "Os workloads alcançam esse serviço? O DNS do cluster resolve? Qual o MTU da rede overlay?" |

Dá para registrar mais de uma instância no mesmo cliente, por exemplo `rede-fora` (numa VPS) e `rede-dentro` (no cluster), e pedir para o agente comparar as duas visões.

## Ferramentas

| Ferramenta | O que faz | Precisa de |
|---|---|---|
| `dns_propagation_check` | Resolve registros A, AAAA, CNAME, MX, TXT ou NS no Google, Cloudflare, Quad9 e no resolver local, lado a lado | – |
| `icmp_ping` | Perda de pacotes e RTT min/média/máx/mdev | `ping` |
| `mtu_path_discovery` | Maior pacote que passa sem fragmentar (ping com Don't Fragment + busca binária) | `ping` (Linux ou macOS) |
| `trace_route` | Lista de saltos até o destino | `mtr` ou `traceroute` |
| `whois_domain_lookup` | Registro WHOIS bruto: registrar, name servers, vencimento | `whois` |
| `bgp_asn_lookup` | ASN, nome do AS, prefixo e país de um IP (Team Cymru) | – |
| `tcp_port_probe` | `open`, `closed` (RST) ou `filtered` (sem resposta) | – |
| `udp_port_probe` | `closed` (ICMP unreachable), `open` (houve resposta) ou `open_or_filtered` | – |
| `tls_cipher_audit` | Quais versões entre TLS 1.0, 1.1, 1.2 e 1.3 o servidor aceita, e o cipher negociado em cada uma | – |
| `ssl_certificate_check` | Subject, emissor, SANs, validade, dias restantes, tamanho da cadeia e se ela é confiável | – |
| `cdn_bypass_probe` | Requisição HTTPS direto no IP da origem, com SNI e header Host corretos | – |
| `http_detailed_probe` | Uma requisição com tempos de DNS / TCP / TLS / TTFB, em HTTP/1.1 ou HTTP/2 | `curl` com HTTP/3 para `http3` |
| `websocket_handshake_test` | Abre conexão ws/wss, manda um ping, mede handshake e RTT do pong; mostra o status HTTP se o upgrade for recusado | – |
| `grpc_health_check` | Chama `grpc.health.v1.Health/Check`, com ou sem TLS | – |
| `http_rate_limit_stress` | Rajada de até 100 GETs; mostra códigos de status, percentis de latência e em que requisição veio o primeiro 429 | – |

"–" quer dizer Node.js puro, nada para instalar. A imagem Docker traz todos os binários da lista, menos um curl com HTTP/3 (o curl do Alpine vem sem).

Nenhuma ferramenta altera nada no destino, todas só observam. Cada uma declara as annotations do MCP (`readOnlyHint`, `openWorldHint`), então clientes que pedem confirmação conseguem diferenciar.

## Instalação

### Local, com npx (stdio)

Precisa de Node.js 22 ou mais novo. Os binários da coluna "Precisa de" têm que estar no `PATH` para essas ferramentas funcionarem; o macOS já vem com `ping`, `traceroute`, `whois` e `curl`.

**Claude Code**

```bash
claude mcp add debugtools -- npx -y debugtools-mcp
```

**Claude Desktop, Cursor, Windsurf** e outros clientes que usam o formato `mcpServers`:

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

### Local, com Docker (stdio)

Não precisa instalar nada além do Docker; as ferramentas de sistema vêm na imagem.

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

### Remoto, via HTTP

Suba o servidor na máquina cujo ponto de vista você quer e conecte qualquer cliente pela rede.

```bash
docker run -d --name debugtools-mcp --restart unless-stopped \
  -p 3000:3000 \
  -e MCP_API_KEY="$(openssl rand -hex 32)" \
  ghcr.io/heraque/debugtools-mcp:latest
```

O transporte HTTP não sobe sem `MCP_API_KEY`. Coloque TLS na frente (Caddy, nginx, load balancer de nuvem, Ingress do Kubernetes) antes de expor na internet: a chave viaja num header.

Conectando um cliente:

```bash
claude mcp add --transport http debugtools https://mcp.exemplo.com.br/mcp \
  --header "Authorization: Bearer $MCP_API_KEY"
```

```json
{
  "mcpServers": {
    "debugtools": {
      "url": "https://mcp.exemplo.com.br/mcp",
      "headers": { "Authorization": "Bearer SUA_CHAVE" }
    }
  }
}
```

No seu próprio código, com o SDK TypeScript:

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const client = new Client({ name: "meu-agente", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("https://mcp.exemplo.com.br/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${process.env.MCP_API_KEY}` } }
  })
);

const result = await client.callTool({
  name: "tcp_port_probe",
  arguments: { ip: "203.0.113.10", port: 443 }
});
console.log(result.content[0].text);
```

Em Python é igual, com `mcp.client.streamable_http.streamablehttp_client`.

### Kubernetes

Os manifests estão em [`k8s/`](k8s/):

```bash
kubectl create secret generic debugtools-mcp-secret --from-literal=api-key="$(openssl rand -hex 32)"
kubectl apply -f k8s/deployment.yaml -f k8s/service.yaml
```

O Deployment roda com UID 1000, root filesystem somente leitura, todas as capabilities removidas e probe em `/healthz`. O Service é `LoadBalancer`; troque para `ClusterIP` se só os workloads do cluster vão usar.

## Transportes e configuração

| Endpoint | Para quê |
|---|---|
| stdio | Padrão quando sobe sem flags. Para clientes locais. |
| `POST /mcp` | Streamable HTTP (spec atual do MCP). Stateless. |
| `GET /sse` + `POST /messages` | Transporte HTTP+SSE legado, para clientes que ainda não falam Streamable HTTP. |
| `GET /healthz` | Health check, sem autenticação. |

| Variável / flag | Padrão | |
|---|---|---|
| `--stdio` / `--http`, ou `MCP_TRANSPORT` | `stdio` (a imagem Docker define `http`) | Transporte |
| `MCP_API_KEY` | – | Bearer token, obrigatório no HTTP |
| `PORT` | `3000` | Porta HTTP |
| `HOST` | `0.0.0.0` | Endereço de bind HTTP |

## Segurança

- Hosts são validados (IPv4, IPv6, ou hostname só com letras, números, pontos e hífens) antes de qualquer execução. Os binários são chamados com `execFile`, então nenhum shell vê o input.
- Os argumentos das ferramentas são validados por JSON schema (zod) com limites fixos: no máximo 20 pings, 100 requisições e 20 conexões paralelas no teste de rate limit, timeouts de 15 s.
- O transporte HTTP exige bearer token, comparado em tempo constante.
- Isto é uma sonda de rede. Quem tem a chave consegue fazer o servidor conectar em qualquer endereço que ele alcança, inclusive faixas privadas e endpoints de metadata de nuvem. Rode numa máquina cuja posição na rede você aceita expor para quem tiver a chave, e não entregue a chave para agentes em que você não confia.
- Use `http_rate_limit_stress` e `cdn_bypass_probe` só em sistemas que são seus ou que você tem autorização para testar.
- As checagens TLS ignoram a validação do certificado de propósito (para inspecionar configurações quebradas). O `ssl_certificate_check` informa à parte se a cadeia é confiável.

Para reportar vulnerabilidades: [SECURITY.md](../SECURITY.md).

## Desenvolvimento

```bash
npm install
npm test
npm run dev                                                # HTTP na :3000, precisa de MCP_API_KEY
npx @modelcontextprotocol/inspector npx tsx src/index.ts   # testar as ferramentas no navegador
```

## Licença

MIT
