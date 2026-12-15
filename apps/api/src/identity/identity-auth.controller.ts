import { Body, Controller, Get, HttpCode, HttpStatus, Inject, NotFoundException, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { CookieOptions, Request, Response } from "express";
import { AuthUserContext } from "@regops/shared";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { LOGIN_COOKIE, SESSION_COOKIE, assertTrustedRequest, readCookie } from "./http-util";
import { IDENTITY_CONFIG, IdentityConfig } from "./identity.config";
import { IdentityAuthService } from "./identity-auth.service";
import { SsoCallbackDto } from "./sso-callback.dto";

/**
 * Backend-for-frontend endpoints for Obligrid Identity sign-in. The browser only ever holds two HttpOnly cookies;
 * tokens and the client secret stay on the server.
 */
@ApiTags("auth")
@Controller("auth/sso")
export class IdentityAuthController {
  constructor(
    @Inject(IDENTITY_CONFIG) private readonly cfg: IdentityConfig,
    private readonly service: IdentityAuthService,
  ) {}

  private requireEnabled(): void {
    if (!this.cfg.enabled) throw new NotFoundException({ code: "SSO_DISABLED", message: "Identity sign-in is not configured." });
  }

  private cookieOptions(maxAgeMs: number): CookieOptions {
    return { httpOnly: true, secure: this.cfg.secureCookies, sameSite: this.cfg.sameSite, path: "/", maxAge: maxAgeMs };
  }

  @Get("status")
  status() {
    return { enabled: this.cfg.enabled };
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.requireEnabled();
    assertTrustedRequest(req, this.cfg.allowedOrigins);
    const { authorizeUrl, loginCookie } = await this.service.startLogin();
    res.cookie(LOGIN_COOKIE, loginCookie, this.cookieOptions(10 * 60_000));
    return { authorizeUrl };
  }

  @Post("callback")
  @HttpCode(HttpStatus.NO_CONTENT)
  async callback(@Body() dto: SsoCallbackDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.requireEnabled();
    assertTrustedRequest(req, this.cfg.allowedOrigins);
    const sessionCookie = await this.service.completeLogin(dto, readCookie(req, LOGIN_COOKIE), {
      ipAddress: req.ip ?? null,
      userAgent: req.header("user-agent") ?? null,
    });
    res.clearCookie(LOGIN_COOKIE, { path: "/" });
    res.cookie(SESSION_COOKIE, sessionCookie, this.cookieOptions(this.cfg.maxAgeMs));
  }

  /** The signed-in user, or 401. Resolved by the same path as every other request. */
  @Get("session")
  @UseGuards(JwtAuthGuard)
  session(@CurrentUser() user: AuthUserContext) {
    return { userId: user.sub, tenantId: user.tenantId, role: user.role, email: user.email };
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.requireEnabled();
    assertTrustedRequest(req, this.cfg.allowedOrigins);
    const result = await this.service.logout(readCookie(req, SESSION_COOKIE));
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    return result;
  }
}
