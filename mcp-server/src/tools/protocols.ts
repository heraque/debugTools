import http from "http";
import https from "https";
import http2 from "http2";
import { execFile } from "child_process";
import { promisify } from "util";
import { WebSocket } from "ws";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { fileURLToPath } from "url";
import path from "path";
import { validateUrl, validateTarget, validatePort } from "../utils/sanitization.js";

const execFilePromise = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../utils/health.proto");

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

const REQUEST_TIMEOUT_MS = 10000;
// Stop reading the body after this many bytes; timings are already known by then.
const MAX_BODY_BYTES = 1024 * 1024;

const ms = (from: bigint, to: bigint) => parseFloat((Number(to - from) / 1e6).toFixed(2));

/**
 * 1. http_detailed_probe
 */
export async function httpDetailedProbe(
  urlString: string,
  method: string = "GET",
  protocolVersion = "http1",
  headers: Record<string, string> = {},
  userAgent = "debugtools-mcp"
): Promise<any> {
  const cleanUrl = validateUrl(urlString, ["http:", "https:"]);
  const cleanMethod = method.toUpperCase();
  if (!(HTTP_METHODS as readonly string[]).includes(cleanMethod)) {
    throw new Error(`Unsupported HTTP method: ${method}. Supported: ${HTTP_METHODS.join(", ")}`);
  }
  const allowedProtocols = ["http1", "http2", "http3"];
  if (!allowedProtocols.includes(protocolVersion)) {
    throw new Error(`Unsupported protocol version: ${protocolVersion}. Supported: ${allowedProtocols.join(", ")}`);
  }

  const customHeaders: Record<string, string> = { "User-Agent": userAgent, ...headers };

  if (protocolVersion === "http3") return runHttp3ProbeWithCurl(cleanUrl.toString(), cleanMethod, customHeaders);
  if (protocolVersion === "http2") return runHttp2Probe(cleanUrl, cleanMethod, customHeaders);
  return runHttp11Probe(cleanUrl, cleanMethod, customHeaders);
}

function runHttp11Probe(url: URL, method: string, headers: Record<string, string>): Promise<any> {
  return new Promise((resolve) => {
    const isHttps = url.protocol === "https:";
    const lib = isHttps ? https : http;
    let done = false;
    const finish = (value: any) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      resolve(value);
    };

    const start = process.hrtime.bigint();
    let dnsAt: bigint | undefined;
    let tcpAt: bigint | undefined;
    let tlsAt: bigint | undefined;

    // agent: false forces a fresh connection. A pooled keep-alive socket would skip DNS, TCP and TLS
    // and report no timings for them.
    const req = lib.request(url, { method, headers, agent: false, rejectUnauthorized: false } as https.RequestOptions, (res) => {
      const ttfbAt = process.hrtime.bigint();
      let bytes = 0;
      let truncated = false;

      const report = () => {
        const end = process.hrtime.bigint();
        const connectedAt = tlsAt ?? tcpAt ?? start;
        finish({
          url: url.toString(),
          success: true,
          protocol: `HTTP/${res.httpVersion}`,
          status_code: res.statusCode,
          status_message: res.statusMessage,
          remote_address: res.socket?.remoteAddress ?? null,
          timings_ms: {
            dns_lookup: dnsAt ? ms(start, dnsAt) : null,
            tcp_connect: tcpAt ? ms(dnsAt ?? start, tcpAt) : null,
            tls_handshake: isHttps && tlsAt && tcpAt ? ms(tcpAt, tlsAt) : null,
            ttfb: ms(connectedAt, ttfbAt),
            total: ms(start, end)
          },
          body_bytes_read: bytes,
          body_truncated: truncated,
          headers: res.headers
        });
      };

      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes >= MAX_BODY_BYTES) {
          truncated = true;
          report();
          res.destroy();
        }
      });
      res.on("end", report);
      res.on("close", report);
    });

    req.on("socket", (socket) => {
      socket.on("lookup", () => (dnsAt = process.hrtime.bigint()));
      socket.on("connect", () => (tcpAt = process.hrtime.bigint()));
      if (isHttps) socket.on("secureConnect", () => (tlsAt = process.hrtime.bigint()));
    });

    req.on("error", (err) => finish({ url: url.toString(), success: false, error: err.message }));

    const deadline = setTimeout(() => {
      req.destroy();
      finish({ url: url.toString(), success: false, error: `Request did not finish within ${REQUEST_TIMEOUT_MS / 1000} s` });
    }, REQUEST_TIMEOUT_MS);

    req.end();
  });
}

// Headers that are illegal in HTTP/2 and make Node throw.
const H2_FORBIDDEN = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "host"]);

function runHttp2Probe(url: URL, method: string, headers: Record<string, string>): Promise<any> {
  return new Promise((resolve) => {
    if (url.protocol !== "https:") {
      resolve({ url: url.toString(), success: false, error: "HTTP/2 probe requires https:// (h2c is not supported)" });
      return;
    }

    let done = false;
    const start = process.hrtime.bigint();
    let sessionAt: bigint | undefined;

    const client = http2.connect(url.origin, { rejectUnauthorized: false });
    const finish = (value: any) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      client.destroy();
      resolve(value);
    };
    const fail = (err: Error) => finish({ url: url.toString(), success: false, error: err.message });

    const deadline = setTimeout(
      () => fail(new Error(`Request did not finish within ${REQUEST_TIMEOUT_MS / 1000} s`)),
      REQUEST_TIMEOUT_MS
    );

    client.on("error", fail);
    // Fires once DNS, TCP, TLS and the HTTP/2 preface are done.
    client.once("connect", () => (sessionAt = process.hrtime.bigint()));

    const requestHeaders: http2.OutgoingHttpHeaders = { ":method": method, ":path": url.pathname + url.search };
    for (const [key, value] of Object.entries(headers)) {
      const name = key.toLowerCase();
      if (!H2_FORBIDDEN.has(name)) requestHeaders[name] = value;
    }

    let req: http2.ClientHttp2Stream;
    try {
      req = client.request(requestHeaders, { endStream: true });
    } catch (err: any) {
      fail(err);
      return;
    }

    let statusCode: number | null = null;
    let responseHeaders: http2.IncomingHttpHeaders = {};
    let ttfbAt: bigint | undefined;
    let bytes = 0;

    const report = () => {
      const end = process.hrtime.bigint();
      finish({
        url: url.toString(),
        success: statusCode !== null,
        protocol: "HTTP/2",
        status_code: statusCode,
        timings_ms: {
          session_connect: sessionAt ? ms(start, sessionAt) : null, // DNS + TCP + TLS + preface combined
          ttfb: ttfbAt ? ms(sessionAt ?? start, ttfbAt) : null,
          total: ms(start, end)
        },
        body_bytes_read: bytes,
        headers: responseHeaders
      });
    };

    req.on("response", (h) => {
      ttfbAt = process.hrtime.bigint();
      statusCode = Number(h[":status"]);
      responseHeaders = h;
    });
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes >= MAX_BODY_BYTES) report();
    });
    req.on("end", report);
    req.on("error", fail);
  });
}

async function runHttp3ProbeWithCurl(url: string, method: string, headers: Record<string, string>) {
  const curlArgs = [
    "-o", "/dev/null",
    "-s", "-S", "-k",
    "--max-time", String(REQUEST_TIMEOUT_MS / 1000),
    "-w", "%{time_namelookup}:%{time_connect}:%{time_appconnect}:%{time_starttransfer}:%{time_total}:%{http_code}:%{http_version}",
    "--http3-only"
  ];
  // curl waits for a body after "-X HEAD"; -I sends a real HEAD request.
  if (method === "HEAD") curlArgs.push("-I");
  else curlArgs.push("-X", method);

  for (const [key, value] of Object.entries(headers)) {
    curlArgs.push("-H", `${key}: ${value}`);
  }
  curlArgs.push("--", url);

  try {
    const { stdout } = await execFilePromise("curl", curlArgs, { timeout: REQUEST_TIMEOUT_MS + 2000 });
    const parts = stdout.trim().split(":");
    if (parts.length < 7) throw new Error(`Unexpected curl output: ${stdout}`);

    const [dns, connect, tls, ttfb, total] = parts.slice(0, 5).map((v) => parseFloat((parseFloat(v) * 1000).toFixed(2)));
    return {
      url,
      success: true,
      protocol: `HTTP/${parts[6]}`,
      status_code: parseInt(parts[5], 10),
      timings_ms: {
        dns_lookup: dns,
        quic_connect: connect,
        tls_handshake: tls,
        ttfb,
        total
      }
    };
  } catch (error: any) {
    const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";
    return {
      url,
      success: false,
      error: `HTTP/3 probe failed: ${stderr || error.message}. The server may not offer HTTP/3, or the local curl lacks HTTP/3 support (check "curl -V" for HTTP3).`
    };
  }
}

/**
 * 2. websocket_handshake_test
 */
export async function websocketHandshakeTest(urlString: string, headers: Record<string, string> = {}) {
  const cleanUrl = validateUrl(urlString, ["ws:", "wss:"]);
  const url = cleanUrl.toString();

  return new Promise((resolve) => {
    let done = false;
    const start = process.hrtime.bigint();
    const ws = new WebSocket(url, { headers, rejectUnauthorized: false, handshakeTimeout: 5000 });

    const finish = (value: any) => {
      if (done) return;
      done = true;
      clearTimeout(pongTimer);
      ws.terminate();
      resolve(value);
    };
    let pongTimer: NodeJS.Timeout | undefined;

    // The server answered the upgrade with a normal HTTP response (401, 403, 404, ...).
    ws.on("unexpected-response", (_req, res) => {
      finish({
        url,
        success: false,
        error: "Server rejected the WebSocket upgrade",
        status_code: res.statusCode,
        status_message: res.statusMessage,
        headers: res.headers
      });
    });

    ws.on("open", () => {
      const openAt = process.hrtime.bigint();
      pongTimer = setTimeout(() => {
        finish({ url, success: false, handshake_ms: ms(start, openAt), error: "Handshake succeeded but no pong within 3 s" });
      }, 3000);
      ws.on("pong", () => {
        finish({ url, success: true, handshake_ms: ms(start, openAt), ping_rtt_ms: ms(openAt, process.hrtime.bigint()), protocol: ws.protocol || null });
      });
      ws.ping();
    });

    ws.on("error", (err) => finish({ url, success: false, error: err.message }));
  });
}

/**
 * 3. grpc_health_check
 */
let healthPackage: any;
function healthClientConstructor() {
  if (!healthPackage) {
    const definition = protoLoader.loadSync(PROTO_PATH, { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
    healthPackage = grpc.loadPackageDefinition(definition) as any;
  }
  return healthPackage.grpc.health.v1.Health;
}

/** Parses "host:port" or "[ipv6]:port". */
export function parseHostPort(target: string): { host: string; port: number } {
  const match = target.trim().match(/^\[([0-9a-fA-F:.]+)\]:(\d+)$/) || target.trim().match(/^([^:\[\]]+):(\d+)$/);
  if (!match) throw new Error("Target must be host:port or [ipv6]:port");
  return { host: validateTarget(match[1]), port: validatePort(parseInt(match[2], 10)) };
}

export async function grpcHealthCheck(target: string, serviceName = "", useTls?: boolean) {
  const { host, port } = parseHostPort(target);
  const tlsEnabled = useTls ?? port === 443;
  const address = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;

  return new Promise((resolve) => {
    let client: any;
    try {
      const HealthClient = healthClientConstructor();
      const credentials = tlsEnabled ? grpc.credentials.createSsl() : grpc.credentials.createInsecure();
      client = new HealthClient(address, credentials);
    } catch (err: any) {
      resolve({ target: address, service: serviceName, tls: tlsEnabled, success: false, error: `Failed to create gRPC client: ${err.message}` });
      return;
    }

    const start = process.hrtime.bigint();
    client.Check({ service: serviceName }, { deadline: Date.now() + 5000 }, (err: any, response: any) => {
      const duration = ms(start, process.hrtime.bigint());
      client.close();
      if (err) {
        resolve({ target: address, service: serviceName, tls: tlsEnabled, success: false, duration_ms: duration, error: err.details || err.message, code: grpc.status[err.code] ?? err.code });
      } else {
        resolve({ target: address, service: serviceName, tls: tlsEnabled, success: true, status: response.status, duration_ms: duration });
      }
    });
  });
}

/**
 * 4. http_rate_limit_stress
 */
export async function httpRateLimitStress(urlString: string, requestsCount = 30, concurrency = 5, userAgent = "debugtools-mcp") {
  const cleanUrl = validateUrl(urlString, ["http:", "https:"]);
  const count = Math.min(Math.max(1, requestsCount), 100);
  const concurrent = Math.min(Math.max(1, concurrency), 20);
  const isHttps = cleanUrl.protocol === "https:";
  const lib = isHttps ? https : http;
  // Reuse connections like a real client would, so the burst measures the rate limiter, not handshakes.
  const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: concurrent, rejectUnauthorized: false } as https.AgentOptions);

  const start = process.hrtime.bigint();
  const statusCodes: Record<number, number> = {};
  const latencies: number[] = [];
  const errors: Record<string, number> = {};
  let remaining = count;
  let firstLimitedAt: number | null = null;
  let sent = 0;

  const sendRequest = (): Promise<void> =>
    new Promise((resolve) => {
      const reqStart = process.hrtime.bigint();
      const index = ++sent;
      const req = lib.request(cleanUrl, { method: "GET", agent, headers: { "User-Agent": userAgent }, timeout: 5000 }, (res) => {
        latencies.push(Number(process.hrtime.bigint() - reqStart) / 1e6);
        const code = res.statusCode || 0;
        statusCodes[code] = (statusCodes[code] || 0) + 1;
        if (code === 429 && firstLimitedAt === null) firstLimitedAt = index;
        res.resume();
        res.on("end", () => resolve());
        res.on("error", () => resolve());
      });
      const fail = (reason: string) => {
        errors[reason] = (errors[reason] || 0) + 1;
        resolve();
      };
      req.on("error", (err: NodeJS.ErrnoException) => fail(err.code || err.message));
      req.on("timeout", () => {
        req.destroy();
        fail("TIMEOUT");
      });
      req.end();
    });

  await Promise.all(
    Array.from({ length: concurrent }, async () => {
      while (remaining > 0) {
        remaining--;
        await sendRequest();
      }
    })
  );
  agent.destroy();

  latencies.sort((a, b) => a - b);
  const pct = (p: number) => parseFloat((latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] || 0).toFixed(2));
  const failures = Object.values(errors).reduce((a, b) => a + b, 0);

  return {
    url: cleanUrl.toString(),
    total_requests_sent: count,
    concurrency_level: concurrent,
    total_duration_ms: ms(start, process.hrtime.bigint()),
    failures_count: failures,
    failures_by_reason: errors,
    status_codes_distribution: statusCodes,
    latencies_percentiles_ms: { p50: pct(0.5), p90: pct(0.9), p99: pct(0.99) },
    rate_limited_429s_detected: (statusCodes[429] || 0) > 0,
    rate_limited_429s_count: statusCodes[429] || 0,
    first_429_at_request: firstLimitedAt
  };
}
