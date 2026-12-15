import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { IDENTITY_CONFIG, loadIdentityConfig } from "./identity.config";
import { IdentityAuthController } from "./identity-auth.controller";
import { IdentityAuthService } from "./identity-auth.service";
import { IdentitySessionService } from "./identity-session.service";
import { OidcClient } from "./oidc.client";

@Module({
  imports: [AuditModule, AuthModule],
  controllers: [IdentityAuthController],
  providers: [
    { provide: IDENTITY_CONFIG, inject: [ConfigService], useFactory: loadIdentityConfig },
    OidcClient,
    IdentitySessionService,
    IdentityAuthService,
  ],
  exports: [IDENTITY_CONFIG, IdentitySessionService],
})
export class IdentityModule {}
