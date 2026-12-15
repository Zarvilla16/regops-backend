import { IsString, Matches, ValidateIf } from "class-validator";

export class BindIdentityOrgDto {
  /** The Obligrid Identity organization id to bind, or null to remove the binding (users of that org then cannot sign in). */
  @ValidateIf((o: BindIdentityOrgDto) => o.identityOrgId !== null)
  @IsString()
  @Matches(/^orgn_[A-Za-z0-9_-]{3,58}$/, { message: "identityOrgId must look like orgn_..." })
  identityOrgId!: string | null;
}
