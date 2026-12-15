import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Obligrid Identity (OpenID Connect) sign-in.
 *
 *  - tenant.identity_org_id: the explicit org -> tenant binding an admin creates when a customer is onboarded.
 *    A token whose org_id has no binding is rejected; a tenant is never created on login.
 *  - "user".identity_sub: Identity's global user id (`user_...`). It is the identity key; email is a display copy.
 *    A person in several organizations has one sub and one local row per tenant, so uniqueness is per tenant.
 *  - auth_login_request: the pending authorization request (state digest, nonce, PKCE verifier), kept server-side
 *    for 10 minutes. Single use.
 *  - auth_session: the backend-for-frontend session. Holds the (encrypted) tokens; the browser only has a cookie
 *    whose keyed digest is session_hash. Like refresh_token these two tables have no tenant_id and no RLS: they are
 *    reached only through a cookie the caller already holds, by digest, before any tenant context exists.
 */
export class IdentitySso1700000080000 implements MigrationInterface {
  name = "IdentitySso1700000080000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE tenant ADD COLUMN identity_org_id varchar(64);`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_tenant_identity_org ON tenant (identity_org_id) WHERE identity_org_id IS NOT NULL AND deleted_at IS NULL;`,
    );

    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN identity_sub varchar(64);`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_user_identity_sub ON "user" (tenant_id, identity_sub) WHERE identity_sub IS NOT NULL AND deleted_at IS NULL;`,
    );

    await queryRunner.query(`
      CREATE TABLE auth_login_request (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        cookie_hash text NOT NULL UNIQUE,
        state_hash text NOT NULL,
        nonce text NOT NULL,
        code_verifier text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`CREATE INDEX idx_auth_login_request_expiry ON auth_login_request (expires_at);`);

    await queryRunner.query(`
      CREATE TABLE auth_session (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_hash text NOT NULL UNIQUE,
        user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
        identity_sub varchar(64) NOT NULL,
        identity_org_id varchar(64) NOT NULL,
        identity_sid varchar(128),
        email varchar(255) NOT NULL,
        role varchar(32) NOT NULL,
        access_token_enc text NOT NULL,
        refresh_token_enc text NOT NULL,
        id_token_enc text,
        access_expires_at timestamptz NOT NULL,
        last_used_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`CREATE INDEX idx_auth_session_user ON auth_session (user_id);`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS auth_session;`);
    await queryRunner.query(`DROP TABLE IF EXISTS auth_login_request;`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_user_identity_sub;`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN IF EXISTS identity_sub;`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_tenant_identity_org;`);
    await queryRunner.query(`ALTER TABLE tenant DROP COLUMN IF EXISTS identity_org_id;`);
  }
}