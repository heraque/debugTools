import { test } from "node:test";
import assert from "node:assert/strict";
import { validateTarget, validatePort, validateUrl } from "../src/utils/sanitization.js";
import { parseHostPort } from "../src/tools/protocols.js";

test("validateTarget accepts hostnames and IPs", () => {
  assert.equal(validateTarget("example.com"), "example.com");
  assert.equal(validateTarget(" 10.0.0.1 "), "10.0.0.1");
  assert.equal(validateTarget("2001:db8::1"), "2001:db8::1");
});

test("validateTarget rejects shell metacharacters and option-like values", () => {
  for (const bad of ["example.com; rm -rf /", "$(id)", "a|b", "-oProxyCommand=x", "a..b", ".example.com", "a\nb", ""]) {
    assert.throws(() => validateTarget(bad), undefined, bad);
  }
});

test("validatePort enforces 1-65535 integers", () => {
  assert.equal(validatePort(443), 443);
  for (const bad of [0, 65536, 1.5, NaN]) assert.throws(() => validatePort(bad));
});

test("validateUrl checks protocol and host", () => {
  assert.equal(validateUrl("https://example.com/x").hostname, "example.com");
  assert.throws(() => validateUrl("file:///etc/passwd"));
  assert.throws(() => validateUrl("ftp://example.com", ["http:", "https:"]));
});

test("parseHostPort handles IPv4, hostnames and bracketed IPv6", () => {
  assert.deepEqual(parseHostPort("api.example.com:443"), { host: "api.example.com", port: 443 });
  assert.deepEqual(parseHostPort("[2001:db8::1]:50051"), { host: "2001:db8::1", port: 50051 });
  assert.throws(() => parseHostPort("example.com"));
  assert.throws(() => parseHostPort("example.com:99999"));
});
