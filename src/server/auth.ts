import type { Request, Response, NextFunction } from "express";
import type { IncomingMessage } from "node:http";
import { logger } from "../core/logger.js";

/**
 * Minimal HTTP Basic Auth, intended for a single operator.
 *
 * It activates ONLY when both COPIERA_USER and COPIERA_PASS are set in the
 * environment. In demo mode you set neither and the app stays open and
 * frictionless. The moment you connect a real account you MUST set them — a
 * copier behind a public URL with start/stop controls cannot be left open.
 *
 * Because the browser caches Basic credentials per origin, the same header is
 * sent on the WebSocket upgrade after the page loads, so the live feed is
 * protected by the same gate without extra work.
 */
export class BasicAuth {
  readonly enabled: boolean;
  private user?: string;
  private pass?: string;

  constructor() {
    this.user = process.env.COPIERA_USER;
    this.pass = process.env.COPIERA_PASS;
    this.enabled = Boolean(this.user && this.pass);
    if (this.enabled) logger.info("auth", "Basic auth ENABLED (COPIERA_USER/COPIERA_PASS set)");
    else logger.warn("auth", "Basic auth DISABLED — set COPIERA_USER & COPIERA_PASS before connecting real accounts");
  }

  /** Validate an Authorization header value. */
  check(header?: string): boolean {
    if (!this.enabled) return true;
    if (!header || !header.startsWith("Basic ")) return false;
    try {
      const [u, p] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
      return u === this.user && p === this.pass;
    } catch {
      return false;
    }
  }

  /** Express middleware. */
  middleware = (req: Request, res: Response, next: NextFunction) => {
    if (this.check(req.headers.authorization)) return next();
    res.set("WWW-Authenticate", 'Basic realm="Copiera"').status(401).send("Authentication required");
  };

  /** ws verifyClient hook. */
  verifyWs = (info: { req: IncomingMessage }): boolean => this.check(info.req.headers.authorization);
}
