import { createHmac } from "node:crypto";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { RuntimeConfig } from "../infra/config.js";
import { authenticated, assertOrigin, registerAccess, sessionCookie } from "./access.js";

// The cookie stays on this server. A distinct pseudonymous proof scopes the PC's
// approval to one authenticated sign-in and exactly one backend.
export function registerDsh(app: FastifyInstance, config: RuntimeConfig) {
  const allowedOrigins = new Set(["127.0.0.1", "localhost"].map(h => `http://${h}:${config.port}`));
  const path = join(process.env.CHATOCV_HOME || config.harnessHome || join(homedir(), ".chatocv-harness"), "chatocv", "ipc", "remoter-2.sock");
  const channels = new Map<Socket, string>();
  const key = (cookie: string) => createHmac("sha256", config.auth.sessionSecret).update("remoter/dsh/2\0" + cookie).digest("hex");
  registerAccess(app, { config, allowedOrigins, onLogout(cookie) {
    if (cookie) for (const [socket, id] of channels) if (id === key(cookie)) socket.destroy();
  }});
  app.get("/api/dsh/v2", { websocket: true }, (ws, request) => {
    try { assertOrigin(request, allowedOrigins); } catch { ws.close(1008); return; }
    if (!authenticated(request, config)) { ws.close(1008); return; }
    const token = key(request.cookies[sessionCookie(config)]!);
    const host = connect(path);
    channels.set(host, token);
    let buffer = "", ready = false;
    host.setEncoding("utf8");
    host.once("connect", () => host.write(JSON.stringify({ token, apiMajor:2 }) + "\n"));
    host.on("error", () => ws.close(1013, "Host offline"));
    host.on("close", () => { channels.delete(host); ws.close(); });
    host.on("data", chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (Buffer.byteLength(line) > 131072 || ws.bufferedAmount > 2097152) return host.destroy();
        if (!ready) {
          try { const hello = JSON.parse(line); ready = hello.type === "local.ready" && hello.apiMajor === 2; if (hello.type === "local.ready" && !ready) return host.destroy(); }
          catch { return host.destroy(); }
        }
        if (ws.readyState === 1) ws.send(line);
      }
      if (Buffer.byteLength(buffer) > 131072) host.destroy();
    });
    ws.on("message", raw => {
      const line = raw.toString();
      if (!ready || !authenticated(request, config) || Buffer.byteLength(line) > 131072 ||
        line.includes("\n") || host.writableLength > 2097152) return host.destroy();
      try {
        const request = JSON.parse(line);
        if (request.jsonrpc !== "2.0" || typeof request.method !== "string" || !request.id) return host.destroy();
        host.write(JSON.stringify({jsonrpc:"2.0",id:request.id,method:request.method,params:request.params}) + "\n");
      } catch { host.destroy(); }
    });
    ws.on("error", () => host.destroy());
    ws.on("close", () => host.destroy());
  });
  app.addHook("onClose", async () => { for (const socket of channels.keys()) socket.destroy(); });
}
