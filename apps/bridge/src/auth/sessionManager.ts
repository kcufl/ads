import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { IncomingMessage } from "node:http";

interface SessionEntry {
  sessionId: string;
  csrfToken: string;
  expiresAt: number;
}

const SESSION_COOKIE = "ads_session";

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

export class SessionManager {
  private bootstrapToken: string | null;
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly ttlMs: number;
  private readonly allowedHosts: Set<string>;
  private readonly allowedOrigins: Set<string>;

  constructor(opts: { host: string; port: number; sessionTtlSec: number; extraOrigins?: string[] }) {
    this.bootstrapToken = crypto.randomBytes(32).toString("hex");
    this.ttlMs = opts.sessionTtlSec * 1000;
    this.allowedHosts = new Set([
      `${opts.host}:${opts.port}`,
      `127.0.0.1:${opts.port}`,
      `localhost:${opts.port}`
    ]);
    this.allowedOrigins = new Set([
      `http://${opts.host}:${opts.port}`,
      `http://127.0.0.1:${opts.port}`,
      `http://localhost:${opts.port}`,
      ...(opts.extraOrigins ?? [])
    ]);
  }

  public getBootstrapToken(): string | null {
    return this.bootstrapToken;
  }

  public exchangeBootstrapToken(token: string): SessionEntry | null {
    if (!this.bootstrapToken || !token) return null;
    const a = Buffer.from(this.bootstrapToken);
    const b = Buffer.from(token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    this.bootstrapToken = null; // 1회용
    return this.createSession();
  }

  public createSession(): SessionEntry {
    const entry: SessionEntry = {
      sessionId: crypto.randomBytes(32).toString("hex"),
      csrfToken: crypto.randomBytes(24).toString("hex"),
      expiresAt: Date.now() + this.ttlMs
    };
    this.sessions.set(entry.sessionId, entry);
    return entry;
  }

  public getSession(cookieHeader: string | undefined): SessionEntry | null {
    const cookies = parseCookies(cookieHeader);
    const sid = cookies[SESSION_COOKIE];
    if (!sid) return null;
    const entry = this.sessions.get(sid);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.sessions.delete(sid);
      return null;
    }
    return entry;
  }

  public checkOriginAndHost(req: Pick<IncomingMessage, "headers">): boolean {
    const host = req.headers.host;
    if (host && !this.allowedHosts.has(host)) {
      return false;
    }
    const origin = req.headers.origin;
    if (origin && !this.allowedOrigins.has(origin)) {
      return false;
    }
    return true;
  }

  public setSessionCookie(res: Response, session: SessionEntry): void {
    const maxAgeSec = Math.floor(this.ttlMs / 1000);
    res.setHeader(
      "Set-Cookie",
      `${SESSION_COOKIE}=${encodeURIComponent(session.sessionId)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`
    );
  }

  public requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.checkOriginAndHost(req)) {
      res.status(403).json({ error: "FORBIDDEN_ORIGIN" });
      return;
    }
    const session = this.getSession(req.headers.cookie);
    if (!session) {
      res.status(401).json({ error: "UNAUTHORIZED" });
      return;
    }
    const mutating = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    if (mutating) {
      const csrf = req.headers["x-csrf-token"];
      if (typeof csrf !== "string" || csrf !== session.csrfToken) {
        res.status(403).json({ error: "INVALID_CSRF_TOKEN" });
        return;
      }
    }
    next();
  };
}
