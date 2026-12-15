import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RuntimeConfig } from "../infra/config.js";
import type { ApiErrorBody } from "../../shared/protocol.js";
import { createSessionToken, verifyPassword, verifySessionToken } from "../infra/auth.js";
import { LoginRateLimiter } from "../infra/rate-limit.js";

export function sessionCookie(config: RuntimeConfig) {
  return config.backend === "dsh" ? "ccr_dsh_session" : "ccr_session";
}
const loginBody = z.object({ password: z.string().min(1).max(256) });

export function registerAccess(app: FastifyInstance, context: {
  config: RuntimeConfig; allowedOrigins: Set<string>; onLogout?: (cookie?: string) => void;
}) {
  const cookie = sessionCookie(context.config);
  const limiter = new LoginRateLimiter();

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/api/auth/status", async (request) => ({ authenticated: authenticated(request, context.config), backend: context.config.backend ?? "claude" }));

  app.post("/api/auth/login", async (request, reply) => {
    assertOrigin(request, context.allowedOrigins);
    const ip = request.ip;
    if (!limiter.allowed(ip)) return reply.code(429).send({ error: "Too many login attempts. Try again shortly." } satisfies ApiErrorBody);
    const body = loginBody.parse(request.body);
    if (!await verifyPassword(body.password, context.config.auth)) {
      limiter.fail(ip);
      return reply.code(401).send({ error: "Incorrect password" } satisfies ApiErrorBody);
    }
    limiter.clear(ip);
    reply.setCookie(cookie, createSessionToken(context.config.auth), {
      path: "/", httpOnly: true, secure: false, sameSite: "strict", maxAge: 7 * 24 * 60 * 60,
    });
    return { ok: true };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    assertOrigin(request, context.allowedOrigins);
    context.onLogout?.(request.cookies[cookie]);
    reply.clearCookie(cookie, { path: "/", secure: false, sameSite: "strict" });
    return { ok: true };
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/") || request.url.startsWith("/api/auth/")) return;
    if (!authenticated(request, context.config)) return reply.code(401).send({ error: "Log in first" } satisfies ApiErrorBody);
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) assertOrigin(request, context.allowedOrigins);
  });
}

// Check the session cookie against the configured signing secret.
export function authenticated(request: FastifyRequest, config: RuntimeConfig): boolean {
  return verifySessionToken(request.cookies[sessionCookie(config)], config.auth);
}

// Require the request's Origin header to match one of the trusted, allowed origins.
export function assertOrigin(request: FastifyRequest, allowed: Set<string>): void {
  const origin = request.headers.origin;
  if (!origin || !allowed.has(origin)) throw new Error("Untrusted request origin");
}
