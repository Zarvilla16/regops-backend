import { IsEnum, IsOptional, IsString, Matches, MinLength } from "class-validator";
import { TenantType } from "@regops/shared";

export class CreateTenantDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsEnum(TenantType)
  type!: TenantType;

  @IsOptional()
  @IsString()
  cbnLicenseNumber?: string;

  /** Obligrid Identity organization this tenant is bound to (e.g. orgn_abc123). Can also be set later. */
  @IsOptional()
  @IsString()
  @Matches(/^orgn_[A-Za-z0-9_-]{3,58}$/, { message: "identityOrgId must look like orgn_..." })
  identityOrgId?: string;
}
