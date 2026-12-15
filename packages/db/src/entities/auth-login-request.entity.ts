import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from "typeorm";

/** A sign-in that has been started but not completed. Single use, expires after 10 minutes. */
@Entity({ name: "auth_login_request" })
export class AuthLoginRequestEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ name: "cookie_hash", type: "text", unique: true })
  cookieHash!: string;

  @Column({ name: "state_hash", type: "text" })
  stateHash!: string;

  @Column({ type: "text" })
  nonce!: string;

  @Column({ name: "code_verifier", type: "text" })
  codeVerifier!: string;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt!: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt!: Date;
}