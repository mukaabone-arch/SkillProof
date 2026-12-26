import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class TipsOptOutDto {
  @IsUUID()
  u!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  t!: string;

  /** false = the page's "Undo": turn tips back on. Default true. */
  @IsOptional()
  @IsBoolean()
  stop?: boolean;
}
