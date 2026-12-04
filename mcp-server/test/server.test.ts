import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

let client: Client;
let httpServer: http.Server;
let httpPort: number;

before(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverTransport);
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);

  httpServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  httpPort = (httpServer.address() as AddressInfo).port;
});

after(async () => {
  await client.close();
  httpServer.close();
});

const call = async (name: string, args: Record<string, unknown>) => {
  const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { isError: res.isError ?? false, body: JSON.parse(res.content[0].text) };
};

test("lists all 15 tools with input schemas and annotations", async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 15);
  for (const tool of tools) {
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.annotations?.destructiveHint, false);
  }
});

test("rejects invalid input before running anything", async () => {
  const res = await client.callTool({ name: "icmp_ping", arguments: { target: "x", count: 500 } });
  assert.equal(res.isError, true);
  const bad = await call("tcp_port_probe", { ip: "1.1.1.1;id", port: 80 });
  assert.equal(bad.isError, true);
});

test("tcp_port_probe reports open and closed ports", async () => {
  const open = await call("tcp_port_probe", { ip: "127.0.0.1", port: httpPort });
  assert.equal(open.body.status, "open");

  // Grab a free port, then close it so nothing listens there.
  const tmp = net.createServer();
  await new Promise<void>((r) => tmp.listen(0, "127.0.0.1", r));
  const freePort = (tmp.address() as AddressInfo).port;
  await new Promise((r) => tmp.close(r));
  const closed = await call("tcp_port_probe", { ip: "127.0.0.1", port: freePort });
  assert.equal(closed.body.status, "closed");
});

test("http_detailed_probe returns status and timings", async () => {
  const { body } = await call("http_detailed_probe", { url: `http://127.0.0.1:${httpPort}/` });
  assert.equal(body.success, true);
  assert.equal(body.status_code, 200);
  assert.equal(typeof body.timings_ms.tcp_connect, "number");
  assert.equal(typeof body.timings_ms.ttfb, "number");
});

test("http_detailed_probe handles HEAD (no body)", async () => {
  const { body } = await call("http_detailed_probe", { url: `http://127.0.0.1:${httpPort}/`, method: "HEAD" });
  assert.equal(body.status_code, 200);
  assert.equal(body.body_bytes_read, 0);
});

test("http_rate_limit_stress counts every request", async () => {
  const { body } = await call("http_rate_limit_stress", { url: `http://127.0.0.1:${httpPort}/`, requests_count: 12, concurrency: 4 });
  assert.equal(body.status_codes_distribution["200"], 12);
  assert.equal(body.rate_limited_429s_detected, false);
});
