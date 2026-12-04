import { createRequire } from "module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { dnsPropagationCheck, icmpPing, mtuPathDiscovery, traceRoute, whoisDomainLookup, bgpAsnLookup } from "./tools/dns.js";
import { tcpPortProbe, udpPortProbe } from "./tools/ports.js";
import { tlsCipherAudit, sslCertificateCheck, cdnBypassProbe } from "./tools/security.js";
import { httpDetailedProbe, websocketHandshakeTest, grpcHealthCheck, httpRateLimitStress, HTTP_METHODS } from "./tools/protocols.js";

const pkg = createRequire(import.meta.url)("../package.json") as { version: string };

export const VERSION = pkg.version;
export const USER_AGENT = `debugtools-mcp/${VERSION}`;

// As sondas só observam o destino; nenhuma altera nada nele.
const probe = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function wrap<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<ToolResult> {
  return async (args) => {
    try {
      // Uma sonda que rodou e não alcançou o destino é um resultado válido, não um erro da ferramenta.
      const result = await fn(args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: "text", text: JSON.stringify({ success: false, error: message }, null, 2) }], isError: true };
    }
  };
}

const host = z.string().min(1).max(253);
const port = z.number().int().min(1).max(65535);
const headers = z.record(z.string(), z.string());

/**
 * Cria um servidor MCP com todas as ferramentas registradas.
 * Cada sessão de transporte precisa da sua instância: um McpServer atende um transporte por vez.
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "debugtools-mcp", title: "debugTools: diagnóstico de rede", version: VERSION },
    {
      instructions:
        "Diagnóstico de rede executado a partir da máquina onde este servidor está instalado. " +
        "Os resultados mostram o que essa máquina enxerga (resolvers DNS, rota, IP público), " +
        "então instale onde precisar desse ponto de vista: um notebook, uma VPS fora da rede ou um pod dentro do cluster."
    }
  );

  // DNS, roteamento e registros
  server.registerTool(
    "dns_propagation_check",
    {
      title: "Propagação de DNS",
      description:
        "Resolve um hostname no Google (8.8.8.8), Cloudflare (1.1.1.1), Quad9 (9.9.9.9) e no resolver local, lado a lado. Útil para achar registros desatualizados ou DNS split-horizon.",
      inputSchema: {
        hostname: host.describe("Domínio a resolver, ex.: exemplo.com.br"),
        record_type: z.enum(["A", "AAAA", "CNAME", "MX", "TXT", "NS"]).default("A").describe("Tipo de registro DNS")
      },
      annotations: probe
    },
    wrap(({ hostname, record_type }) => dnsPropagationCheck(hostname, record_type))
  );

  server.registerTool(
    "icmp_ping",
    {
      title: "Ping ICMP",
      description: "Envia pacotes ICMP echo e retorna a perda de pacotes e o RTT mín/média/máx/mdev.",
      inputSchema: {
        target: host.describe("IP ou hostname"),
        count: z.number().int().min(1).max(20).default(4).describe("Quantidade de pacotes (1-20)")
      },
      annotations: probe
    },
    wrap(({ target, count }) => icmpPing(target, count))
  );

  server.registerTool(
    "mtu_path_discovery",
    {
      title: "Descoberta de MTU do caminho",
      description:
        "Descobre o maior pacote que chega ao destino sem fragmentar, com ping usando o bit Don't Fragment e busca binária. Útil para problemas com VPN, túneis e redes overlay.",
      inputSchema: {
        target: host.describe("IP ou hostname"),
        start_size: z.number().int().min(576).max(9000).default(1500).describe("Maior MTU a testar, em bytes")
      },
      annotations: probe
    },
    wrap(({ target, start_size }) => mtuPathDiscovery(target, start_size))
  );

  server.registerTool(
    "trace_route",
    {
      title: "Traceroute",
      description: "Lista os saltos de rede entre esta máquina e o destino, com mtr em modo report (ou traceroute, se o mtr não estiver disponível).",
      inputSchema: { target: host.describe("IP ou hostname") },
      annotations: probe
    },
    wrap(({ target }) => traceRoute(target))
  );

  server.registerTool(
    "whois_domain_lookup",
    {
      title: "Consulta WHOIS",
      description: "Retorna o registro WHOIS bruto de um domínio: registrar, name servers, datas de criação e de vencimento.",
      inputSchema: { domain: host.describe("Nome de domínio, ex.: exemplo.com.br") },
      annotations: probe
    },
    wrap(({ domain }) => whoisDomainLookup(domain))
  );

  server.registerTool(
    "bgp_asn_lookup",
    {
      title: "Consulta de ASN (BGP)",
      description: "Descobre o sistema autônomo (ASN), o nome do AS, o prefixo anunciado, o país e o registro de um IP público, pelo serviço DNS da Team Cymru.",
      inputSchema: { ip: host.describe("Endereço IPv4 ou IPv6 público") },
      annotations: probe
    },
    wrap(({ ip }) => bgpAsnLookup(ip))
  );

  // Portas
  server.registerTool(
    "tcp_port_probe",
    {
      title: "Teste de porta TCP",
      description:
        "Abre uma conexão TCP na porta e retorna open (handshake completo), closed (conexão recusada) ou filtered (sem resposta até o timeout, normalmente firewall descartando pacotes).",
      inputSchema: {
        ip: host.describe("IP ou hostname"),
        port: port.describe("Porta TCP"),
        timeout_ms: z.number().int().min(100).max(15000).default(2000).describe("Timeout da conexão em milissegundos")
      },
      annotations: probe
    },
    wrap(({ ip, port, timeout_ms }) => tcpPortProbe(ip, port, timeout_ms))
  );

  server.registerTool(
    "udp_port_probe",
    {
      title: "Teste de porta UDP",
      description:
        "Envia um datagrama UDP vazio. Resposta ICMP port-unreachable significa closed; silêncio significa open ou filtered (sem resposta da aplicação, o UDP não permite distinguir os dois).",
      inputSchema: {
        ip: host.describe("IP ou hostname"),
        port: port.describe("Porta UDP")
      },
      annotations: probe
    },
    wrap(({ ip, port }) => udpPortProbe(ip, port))
  );

  // TLS
  server.registerTool(
    "tls_cipher_audit",
    {
      title: "Versões TLS aceitas",
      description:
        "Testa TLS 1.0, 1.1, 1.2 e 1.3, uma versão por vez, e retorna quais o servidor aceita e o cipher negociado em cada uma.",
      inputSchema: {
        hostname: host.describe("Hostname (também enviado como SNI)"),
        port: port.default(443).describe("Porta TLS")
      },
      annotations: probe
    },
    wrap(({ hostname, port }) => tlsCipherAudit(hostname, port))
  );

  server.registerTool(
    "ssl_certificate_check",
    {
      title: "Certificado TLS",
      description:
        "Obtém o certificado apresentado pelo servidor e retorna subject, emissor, SANs, validade, dias até vencer, tamanho da cadeia e se ela é confiável pelas CAs do sistema.",
      inputSchema: {
        hostname: host.describe("Hostname (também enviado como SNI)"),
        port: port.default(443).describe("Porta TLS")
      },
      annotations: probe
    },
    wrap(({ hostname, port }) => sslCertificateCheck(hostname, port))
  );

  server.registerTool(
    "cdn_bypass_probe",
    {
      title: "Teste direto na origem (bypass de CDN)",
      description:
        "Faz uma requisição HTTPS direto no IP da origem, com SNI e header Host corretos, sem passar pela CDN ou proxy da frente. Serve para ver se a origem responde e se está exposta na internet.",
      inputSchema: {
        origin_ip: host.describe("IP do servidor de origem ou do load balancer"),
        domain: host.describe("Hostname enviado como SNI e header Host"),
        port: port.default(443).describe("Porta HTTPS")
      },
      annotations: probe
    },
    wrap(({ origin_ip, domain, port }) => cdnBypassProbe(origin_ip, domain, port, USER_AGENT))
  );

  // Protocolos de aplicação
  server.registerTool(
    "http_detailed_probe",
    {
      title: "Requisição HTTP com tempos",
      description:
        "Faz uma requisição HTTP e separa o tempo gasto em DNS, conexão TCP, handshake TLS e tempo até o primeiro byte. Suporta HTTP/1.1 e HTTP/2. HTTP/3 só funciona onde o curl local tem suporte a HTTP/3 (não é o caso da imagem Docker oficial).",
      inputSchema: {
        url: z.string().url().describe("URL completa http:// ou https://"),
        method: z.enum(HTTP_METHODS).default("GET").describe("Método HTTP"),
        protocol_version: z.enum(["http1", "http2", "http3"]).default("http1").describe("Versão do HTTP"),
        headers: headers.optional().describe("Headers extras da requisição"),
        user_agent: z.string().max(512).optional().describe("Header User-Agent a enviar")
      },
      annotations: { ...probe, readOnlyHint: false, idempotentHint: false }
    },
    wrap(({ url, method, protocol_version, headers, user_agent }) =>
      httpDetailedProbe(url, method, protocol_version, headers, user_agent ?? USER_AGENT)
    )
  );

  server.registerTool(
    "websocket_handshake_test",
    {
      title: "Handshake WebSocket",
      description: "Abre uma conexão ws:// ou wss://, manda um frame de ping e espera o pong. Retorna o tempo do handshake e o RTT do ping.",
      inputSchema: {
        url: z.string().url().describe("URL ws:// ou wss://"),
        headers: headers.optional().describe("Headers extras do handshake, ex.: Authorization ou Origin")
      },
      annotations: probe
    },
    wrap(({ url, headers }) => websocketHandshakeTest(url, headers))
  );

  server.registerTool(
    "grpc_health_check",
    {
      title: "Health check gRPC",
      description: "Chama o método padrão grpc.health.v1.Health/Check num servidor gRPC e retorna o status.",
      inputSchema: {
        target: z.string().min(3).max(300).describe("host:porta, ex.: api.exemplo.com.br:443 ou [2001:db8::1]:50051"),
        service_name: z.string().max(256).default("").describe("Serviço a checar; string vazia checa o servidor inteiro"),
        use_tls: z.boolean().optional().describe("Usar TLS. Padrão: true na porta 443, false nas demais")
      },
      annotations: probe
    },
    wrap(({ target, service_name, use_tls }) => grpcHealthCheck(target, service_name, use_tls))
  );

  server.registerTool(
    "http_rate_limit_stress",
    {
      title: "Teste de rate limit",
      description:
        "Envia uma rajada curta de GETs (até 100) e retorna a distribuição de códigos de status e os percentis de latência, para confirmar se WAF, gateway ou ingress começa a responder 429. Use só em sistemas que você tem autorização para testar.",
      inputSchema: {
        url: z.string().url().describe("URL completa http:// ou https://"),
        requests_count: z.number().int().min(1).max(100).default(30).describe("Total de requisições (1-100)"),
        concurrency: z.number().int().min(1).max(20).default(5).describe("Requisições em paralelo (1-20)")
      },
      annotations: { ...probe, readOnlyHint: false, idempotentHint: false }
    },
    wrap(({ url, requests_count, concurrency }) => httpRateLimitStress(url, requests_count, concurrency, USER_AGENT))
  );

  return server;
}
