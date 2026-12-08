import { SalesOrderStatus } from '../../generated/prisma/client';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';

export class UpdateSalesOrderStatusDto {
  @ApiProperty({
    example: 'IN_PRODUCTION',
    enum: SalesOrderStatus,
  })
  @IsEnum(SalesOrderStatus)
  status!: SalesOrderStatus;
}
