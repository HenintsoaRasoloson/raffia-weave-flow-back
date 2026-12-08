import { ProductionStatus } from '../../generated/prisma/client';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateProductionProgressDto {
  @ApiProperty({ example: 72, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  progress!: number;

  @ApiProperty({
    example: 'IN_PROGRESS',
    enum: ProductionStatus,
    required: false,
  })
  @IsOptional()
  @IsEnum(ProductionStatus)
  status?: ProductionStatus;
}
