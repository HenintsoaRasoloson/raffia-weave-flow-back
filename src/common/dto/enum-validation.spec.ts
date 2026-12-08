import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateClientDto } from '../../clients/dto/create-client.dto';
import { CreateInvoiceDto } from '../../invoices/dto/create-invoice.dto';
import { CreateProductDto } from '../../products/dto/create-product.dto';

type DtoClass = new () => object;

const cases: [string, DtoClass, string, string[]][] = [
  ['client', CreateClientDto, 'legalForm', ['INDIVIDUAL', 'COMPANY']],
  [
    'invoice',
    CreateInvoiceDto,
    'type',
    ['PROFORMA', 'DEPOSIT', 'INTERMEDIATE', 'FINAL', 'CREDIT_NOTE'],
  ],
  ['product variant', CreateProductDto, 'variants.size', ['PM', 'MM', 'GM']],
  ['product', CreateProductDto, 'ownership', ['COMPANY', 'CLIENT']],
];

async function isRejected(dto: DtoClass, path: string, value: string) {
  const [field, nested] = path.split('.');
  const payload = { [field]: nested ? [{ [nested]: value }] : value };
  const errors = await validate(plainToInstance(dto, payload));
  return errors.some((error) => error.property === field);
}

describe('DTO enum validation', () => {
  it.each(cases)(
    '%s accepts exactly its own values for %#',
    async (_name, dto, field, values) => {
      for (const value of values) {
        await expect(isRejected(dto, field, value)).resolves.toBe(false);
      }
      await expect(isRejected(dto, field, 'ARCHIVED')).resolves.toBe(true);
    },
  );
});
