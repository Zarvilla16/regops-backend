import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Request } from "express";

/** Reads one cookie from the raw header (no cookie-parser dependency). */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export const SESSION_COOKIE = "regops_sid";
export const LOGIN_COOKIE = "regops_login";

/**
 * CSRF defence for cookie-authenticated requests: a custom header (which a cross-site form or image cannot set) and,
 * when the browser sends one, an Origin that is one of our allowed frontends.
 */
export function assertTrustedRequest(req: Request, allowedOrigins: string[]): void {
  if (!req.header("x-requested-with")) {
    throw new BadRequestException({ code: "CSRF_HEADER_MISSING", message: "Missing X-Requested-With header." });
  }
  const origin = req.header("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    throw new ForbiddenException({ code: "ORIGIN_NOT_ALLOWED", message: "Request origin is not allowed." });
  }
}
