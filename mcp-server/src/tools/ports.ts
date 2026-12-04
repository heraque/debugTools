import net from "net";
import dgram from "dgram";
import { lookup } from "dns/promises";
import { validateTarget, validatePort } from "../utils/sanitization.js";

type TcpStatus = "open" | "closed" | "filtered" | "error";

/**
 * 1. tcp_port_probe
 * open: handshake completed. closed: RST (ECONNREFUSED). filtered: no answer or ICMP unreachable.
 */
export async function tcpPortProbe(ip: string, port: number, timeoutMs = 2000): Promise<any> {
  const cleanIp = validateTarget(ip);
  const cleanPort = validatePort(port);
  const timeout = Math.min(Math.max(100, timeoutMs), 15000);

  return new Promise((resolve) => {
    const startTime = process.hrtime.bigint();
    const socket = new net.Socket();
    let resolved = false;

    const finish = (status: TcpStatus, detail?: string) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      socket.destroy();
      const durationMs = Number(process.hrtime.bigint() - startTime) / 1e6;
      resolve({
        target_ip: cleanIp,
        port: cleanPort,
        status,
        duration_ms: parseFloat(durationMs.toFixed(2)),
        ...(detail ? { detail } : {})
      });
    };

    // socket.setTimeout only covers idle time after connect; this covers the whole attempt.
    const timer = setTimeout(() => finish("filtered", `No response within ${timeout} ms (packets likely dropped by a firewall)`), timeout);

    socket.on("error", (err: NodeJS.ErrnoException) => {
      switch (err.code) {
        case "ECONNREFUSED":
          return finish("closed", "Connection refused (RST received)");
        case "ETIMEDOUT":
        case "EHOSTUNREACH":
        case "ENETUNREACH":
          return finish("filtered", err.code);
        default:
          return finish("error", err.message || err.code);
      }
    });

    socket.connect(cleanPort, cleanIp, () => finish("open"));
  });
}

/**
 * 2. udp_port_probe
 * Sends a zero-byte datagram on a connected socket. Linux reports an ICMP port-unreachable
 * reply as ECONNREFUSED on the next socket operation. Silence means open or filtered.
 */
export async function udpPortProbe(ip: string, port: number, timeoutMs = 1500): Promise<any> {
  const cleanIp = validateTarget(ip);
  const cleanPort = validatePort(port);
  const timeout = Math.min(Math.max(500, timeoutMs), 5000);

  let address: string;
  let family: number;
  try {
    ({ address, family } = await lookup(cleanIp));
  } catch (err: any) {
    return { target_ip: cleanIp, port: cleanPort, status: "error", detail: `DNS lookup failed: ${err.code || err.message}` };
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket(family === 6 ? "udp6" : "udp4");
    let resolved = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (status: "open" | "open_or_filtered" | "closed" | "error", detail: string) => {
      if (resolved) return;
      resolved = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve({ target_ip: cleanIp, resolved_address: address, port: cleanPort, status, detail });
    };

    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED" || err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH") {
        finish("closed", `ICMP unreachable received (${err.code})`);
      } else {
        finish("error", err.message || String(err.code));
      }
    });

    // A reply means something is listening.
    socket.on("message", () => finish("open", "Received a UDP reply"));

    socket.connect(cleanPort, address, () => {
      socket.send(Buffer.alloc(0), (err) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ECONNREFUSED") finish("closed", "ICMP port unreachable");
          else finish("error", err.message);
          return;
        }
        timer = setTimeout(() => {
          finish("open_or_filtered", "No ICMP unreachable reply: the port is open or a firewall drops the packets");
        }, timeout);
      });
    });
  });
}
