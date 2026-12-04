import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

const API_KEY = "test-key";
let proc: ChildProcess;
let base: string;

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  proc = spawn(process.execPath, ["--import", "tsx", entry, "--http"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", MCP_API_KEY: API_KEY },
    stdio: ["ignore", "ignore", "pipe"]
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});

after(() => {
  proc.kill();
});

test("healthz is public, MCP endpoints need the token", async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/mcp`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await fetch(`${base}/sse`)).status, 401);
});

const auth = { headers: { Authorization: `Bearer ${API_KEY}` } };

test("Streamable HTTP client can list tools", async () => {
  const client = new Client({ name: "t", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: auth }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 15);
  await client.close();
});

test("two legacy SSE clients work at the same time", async () => {
  const make = async () => {
    const c = new Client({ name: "t", version: "0" });
    await c.connect(
      new SSEClientTransport(new URL(`${base}/sse`), {
        requestInit: auth,
        eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as object), ...auth.headers } }) }
      })
    );
    return c;
  };
  const [a, b] = await Promise.all([make(), make()]);
  const [ta, tb] = await Promise.all([a.listTools(), b.listTools()]);
  assert.equal(ta.tools.length, 15);
  assert.equal(tb.tools.length, 15);
  await Promise.all([a.close(), b.close()]);
});
