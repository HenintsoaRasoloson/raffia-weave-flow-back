import { ApiProperty } from '@nestjs/swagger';

export class SalesOrderStatusCountsDto {
  @ApiProperty({
    description: 'Nombre de commandes pour chaque statut',
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { TO_PROCESS: 3, IN_PRODUCTION: 2, DELIVERED: 1 },
  })
  counts!: Record<string, number>;
}
