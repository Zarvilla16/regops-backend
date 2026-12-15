import { IsString, MaxLength } from "class-validator";

export class SsoCallbackDto {
  @IsString()
  @MaxLength(2048)
  code!: string;

  @IsString()
  @MaxLength(512)
  state!: string;

  @IsString()
  @MaxLength(512)
  iss!: string;
}
