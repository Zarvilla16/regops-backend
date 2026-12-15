import { ExecutionContext, Injectable } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  /**
   * A request authenticated by an Obligrid Identity session cookie has already been verified and had `req.user` set
   * by TenantContextMiddleware; there is no Bearer token for passport to read. Legacy Bearer requests go through
   * passport as before.
   */
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (req.authSource === "session" && req.user) return true;
    return super.canActivate(context);
  }
}
