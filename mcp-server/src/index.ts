#!/usr/bin/env node
import { timingSafeEqual } from "crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { createServer, VERSION } from "./server.js";

// stdout belongs to the MCP protocol in stdio mode, so every log line goes to stderr.
const log = (...args: unknown[]) => console.error("[debugtools-mcp]", ...args);

function parseTransport(): "stdio" | "http" {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.error(`debugtools-mcp ${VERSION}

Usage:
  debugtools-mcp            stdio transport (default, for local MCP clients)
  debugtools-mcp --http     HTTP transport (Streamable HTTP on /mcp, legacy SSE on /sse)

Environment:
  MCP_TRANSPORT   stdio | http (same as the flags)
  MCP_API_KEY     bearer token required by the HTTP transport
  PORT            HTTP port (default 3000)
  HOST            HTTP bind address (default 0.0.0.0)`);
    process.exit(0);
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.error(VERSION);
    process.exit(0);
  }
  if (argv.includes("--http")) return "http";
  if (argv.includes("--stdio")) return "stdio";
  const fromEnv = (process.env.MCP_TRANSPORT || "stdio").toLowerCase();
  if (fromEnv !== "stdio" && fromEnv !== "http") {
    log(`Invalid MCP_TRANSPORT "${fromEnv}". Use "stdio" or "http".`);
    process.exit(1);
  }
  return fromEnv;
}

async function startStdio() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  log(`v${VERSION} running on stdio`);
}

function bearerAuth(apiKey: string) {
  const expected = Buffer.from(apiKey);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? Buffer.from(header.slice(7).trim()) : Buffer.alloc(0);
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}

async function startHttp() {
  const apiKey = process.env.MCP_API_KEY;
  if (!apiKey) {
    log("MCP_API_KEY is required for the HTTP transport. Refusing to start an open diagnostics endpoint.");
    process.exit(1);
  }

  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "0.0.0.0";
  const app = express();
  app.disable("x-powered-by");

  // Liveness/readiness probe, no auth.
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: VERSION });
  });

  const auth = bearerAuth(apiKey);

  // Streamable HTTP (current MCP spec). Stateless: one server and transport per request.
  app.post("/mcp", auth, express.json({ limit: "1mb" }), async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log("Error handling /mcp request:", error);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };
  app.get("/mcp", auth, methodNotAllowed);
  app.delete("/mcp", auth, methodNotAllowed);

  // Legacy HTTP+SSE transport (MCP spec 2024-11-05), kept for older clients.
  const sseSessions = new Map<string, SSEServerTransport>();

  app.get("/sse", auth, async (_req, res) => {
    const transport = new SSEServerTransport("/messages", res);
    const server = createServer();
    sseSessions.set(transport.sessionId, transport);
    res.on("close", () => {
      sseSessions.delete(transport.sessionId);
      server.close().catch(() => {});
    });
    await server.connect(transport);
  });

  app.post("/messages", auth, express.json({ limit: "1mb" }), async (req, res) => {
    const sessionId = String(req.query.sessionId ?? "");
    const transport = sseSessions.get(sessionId);
    if (!transport) {
      res.status(404).json({ error: "Unknown sessionId. Open a new connection at /sse." });
      return;
    }
    await transport.handlePostMessage(req, res, req.body);
  });

  const httpServer = app.listen(port, host, () => {
    log(`v${VERSION} listening on http://${host}:${port}`);
    log(`Streamable HTTP: POST /mcp | legacy SSE: GET /sse | health: GET /healthz`);
  });

  const shutdown = () => {
    log("Shutting down");
    for (const transport of sseSessions.values()) transport.close().catch(() => {});
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

const mode = parseTransport();
(mode === "http" ? startHttp() : startStdio()).catch((error) => {
  log("Fatal:", error);
  process.exit(1);
});
