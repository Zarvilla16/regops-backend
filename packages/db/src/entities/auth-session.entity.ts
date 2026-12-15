import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/** Backend-for-frontend session. Tokens are encrypted at rest (see SessionCryptoService). */
@Entity({ name: "auth_session" })
export class AuthSessionEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ name: "session_hash", type: "text", unique: true })
  sessionHash!: string;

  @Column({ name: "user_id", type: "uuid" })
  @Index()
  userId!: string;

  @Column({ name: "tenant_id", type: "uuid" })
  tenantId!: string;

  @Column({ name: "identity_sub", type: "varchar", length: 64 })
  identitySub!: string;

  @Column({ name: "identity_org_id", type: "varchar", length: 64 })
  identityOrgId!: string;

  @Column({ name: "identity_sid", type: "varchar", length: 128, nullable: true })
  identitySid!: string | null;

  @Column({ type: "varchar", length: 255 })
  email!: string;

  @Column({ type: "varchar", length: 32 })
  role!: string;

  @Column({ name: "access_token_enc", type: "text" })
  accessTokenEnc!: string;

  @Column({ name: "refresh_token_enc", type: "text" })
  refreshTokenEnc!: string;

  @Column({ name: "id_token_enc", type: "text", nullable: true })
  idTokenEnc!: string | null;

  @Column({ name: "access_expires_at", type: "timestamptz" })
  accessExpiresAt!: Date;

  @Column({ name: "last_used_at", type: "timestamptz" })
  lastUsedAt!: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt!: Date;
}