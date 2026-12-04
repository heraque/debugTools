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

// Probes only observe the target; none of them change anything on it.
const probe = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function wrap<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<ToolResult> {
  return async (args) => {
    try {
      // A probe that ran and found the target unreachable is a valid result, not a tool error.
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
 * Builds a new MCP server with every tool registered.
 * Each transport session needs its own instance: an McpServer serves one transport at a time.
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "debugtools-mcp", title: "debugTools network diagnostics", version: VERSION },
    {
      instructions:
        "Network diagnostics run from the machine where this server is installed. " +
        "Results show what that machine sees (its DNS resolvers, its route, its public IP), " +
        "so install it wherever you need that point of view: a laptop, a VPS outside your network, or a pod inside a cluster."
    }
  );

  // DNS, routing and registry data
  server.registerTool(
    "dns_propagation_check",
    {
      title: "DNS propagation check",
      description:
        "Resolve a hostname against Google (8.8.8.8), Cloudflare (1.1.1.1), Quad9 (9.9.9.9) and the host's own resolver, side by side. Use it to spot stale records or split-horizon DNS.",
      inputSchema: {
        hostname: host.describe("Domain to resolve, e.g. example.com"),
        record_type: z.enum(["A", "AAAA", "CNAME", "MX", "TXT", "NS"]).default("A").describe("DNS record type")
      },
      annotations: probe
    },
    wrap(({ hostname, record_type }) => dnsPropagationCheck(hostname, record_type))
  );

  server.registerTool(
    "icmp_ping",
    {
      title: "ICMP ping",
      description: "Send ICMP echo requests and report packet loss and min/avg/max/mdev round-trip time.",
      inputSchema: {
        target: host.describe("IP address or hostname"),
        count: z.number().int().min(1).max(20).default(4).describe("Number of packets (1-20)")
      },
      annotations: probe
    },
    wrap(({ target, count }) => icmpPing(target, count))
  );

  server.registerTool(
    "mtu_path_discovery",
    {
      title: "Path MTU discovery",
      description:
        "Find the largest packet that reaches the target without fragmentation, using ping with the Don't Fragment bit and a binary search. Useful for VPN, tunnel and overlay network problems.",
      inputSchema: {
        target: host.describe("IP address or hostname"),
        start_size: z.number().int().min(576).max(9000).default(1500).describe("Largest MTU to try, in bytes")
      },
      annotations: probe
    },
    wrap(({ target, start_size }) => mtuPathDiscovery(target, start_size))
  );

  server.registerTool(
    "trace_route",
    {
      title: "Traceroute",
      description: "List the network hops between this host and the target, using mtr in report mode (falls back to traceroute).",
      inputSchema: { target: host.describe("IP address or hostname") },
      annotations: probe
    },
    wrap(({ target }) => traceRoute(target))
  );

  server.registerTool(
    "whois_domain_lookup",
    {
      title: "WHOIS lookup",
      description: "Return the raw WHOIS record of a domain: registrar, name servers, creation and expiry dates.",
      inputSchema: { domain: host.describe("Domain name, e.g. example.com") },
      annotations: probe
    },
    wrap(({ domain }) => whoisDomainLookup(domain))
  );

  server.registerTool(
    "bgp_asn_lookup",
    {
      title: "BGP ASN lookup",
      description: "Find the autonomous system (ASN), announced prefix, country and registry for a public IP, via the Team Cymru DNS service.",
      inputSchema: { ip: host.describe("Public IPv4 or IPv6 address") },
      annotations: probe
    },
    wrap(({ ip }) => bgpAsnLookup(ip))
  );

  // Ports
  server.registerTool(
    "tcp_port_probe",
    {
      title: "TCP port probe",
      description:
        "Open a TCP connection to a port and report open (handshake completed), closed (connection refused) or filtered (no answer before the timeout, usually a firewall dropping packets).",
      inputSchema: {
        ip: host.describe("IP address or hostname"),
        port: port.describe("TCP port"),
        timeout_ms: z.number().int().min(100).max(15000).default(2000).describe("Connection timeout in milliseconds")
      },
      annotations: probe
    },
    wrap(({ ip, port, timeout_ms }) => tcpPortProbe(ip, port, timeout_ms))
  );

  server.registerTool(
    "udp_port_probe",
    {
      title: "UDP port probe",
      description:
        "Send an empty UDP datagram. An ICMP port-unreachable reply means closed; silence means open or filtered (UDP cannot tell those apart without an application-level reply).",
      inputSchema: {
        ip: host.describe("IP address or hostname"),
        port: port.describe("UDP port")
      },
      annotations: probe
    },
    wrap(({ ip, port }) => udpPortProbe(ip, port))
  );

  // TLS
  server.registerTool(
    "tls_cipher_audit",
    {
      title: "TLS version audit",
      description:
        "Try TLS 1.0, 1.1, 1.2 and 1.3 one at a time and report which versions the server accepts and the cipher it negotiated for each.",
      inputSchema: {
        hostname: host.describe("Hostname (also sent as SNI)"),
        port: port.default(443).describe("TLS port")
      },
      annotations: probe
    },
    wrap(({ hostname, port }) => tlsCipherAudit(hostname, port))
  );

  server.registerTool(
    "ssl_certificate_check",
    {
      title: "TLS certificate check",
      description:
        "Fetch the certificate a server presents and report subject, issuer, SANs, validity dates, days until expiry, chain length and whether it validates against the system CA store.",
      inputSchema: {
        hostname: host.describe("Hostname (also sent as SNI)"),
        port: port.default(443).describe("TLS port")
      },
      annotations: probe
    },
    wrap(({ hostname, port }) => sslCertificateCheck(hostname, port))
  );

  server.registerTool(
    "cdn_bypass_probe",
    {
      title: "Origin probe (CDN bypass)",
      description:
        "Send an HTTPS request straight to an origin IP with the right SNI and Host header, skipping the CDN or proxy in front of it. Use it to check if the origin answers and whether it is exposed to the internet.",
      inputSchema: {
        origin_ip: host.describe("Origin server or load balancer IP"),
        domain: host.describe("Hostname to send as SNI and Host header"),
        port: port.default(443).describe("HTTPS port")
      },
      annotations: probe
    },
    wrap(({ origin_ip, domain, port }) => cdnBypassProbe(origin_ip, domain, port, USER_AGENT))
  );

  // Application protocols
  server.registerTool(
    "http_detailed_probe",
    {
      title: "HTTP request with timings",
      description:
        "Make one HTTP request and break down the time spent in DNS, TCP connect, TLS handshake and time to first byte. Supports HTTP/1.1 and HTTP/2. HTTP/3 works only where the local curl was built with HTTP/3 support (not the case in the official Docker image).",
      inputSchema: {
        url: z.string().url().describe("Full http:// or https:// URL"),
        method: z.enum(HTTP_METHODS).default("GET").describe("HTTP method"),
        protocol_version: z.enum(["http1", "http2", "http3"]).default("http1").describe("HTTP version"),
        headers: headers.optional().describe("Extra request headers"),
        user_agent: z.string().max(512).optional().describe("User-Agent header to send")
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
      title: "WebSocket handshake test",
      description: "Open a ws:// or wss:// connection, then send a ping frame and wait for the pong. Reports handshake time and ping round trip.",
      inputSchema: {
        url: z.string().url().describe("ws:// or wss:// URL"),
        headers: headers.optional().describe("Extra handshake headers, e.g. Authorization or Origin")
      },
      annotations: probe
    },
    wrap(({ url, headers }) => websocketHandshakeTest(url, headers))
  );

  server.registerTool(
    "grpc_health_check",
    {
      title: "gRPC health check",
      description: "Call the standard grpc.health.v1.Health/Check method on a gRPC server and return its serving status.",
      inputSchema: {
        target: z.string().min(3).max(300).describe("host:port, e.g. api.example.com:443 or [2001:db8::1]:50051"),
        service_name: z.string().max(256).default("").describe("Service to check; empty string checks the whole server"),
        use_tls: z.boolean().optional().describe("Use TLS. Defaults to true when the port is 443, false otherwise")
      },
      annotations: probe
    },
    wrap(({ target, service_name, use_tls }) => grpcHealthCheck(target, service_name, use_tls))
  );

  server.registerTool(
    "http_rate_limit_stress",
    {
      title: "Rate limit check",
      description:
        "Send a short burst of GET requests (up to 100) and report the status code distribution and latency percentiles, to confirm a WAF, gateway or ingress starts answering 429. Only use against systems you are allowed to test.",
      inputSchema: {
        url: z.string().url().describe("Full http:// or https:// URL"),
        requests_count: z.number().int().min(1).max(100).default(30).describe("Total requests (1-100)"),
        concurrency: z.number().int().min(1).max(20).default(5).describe("Parallel requests (1-20)")
      },
      annotations: { ...probe, readOnlyHint: false, idempotentHint: false }
    },
    wrap(({ url, requests_count, concurrency }) => httpRateLimitStress(url, requests_count, concurrency, USER_AGENT))
  );

  return server;
}
