import type { CompanyLogoKind } from '../generated/prisma/client';

export const DEFAULT_COMPANY_NAME = 'Atelier Raphia';

export {
  DEFAULT_CURRENCY,
  DEFAULT_EUR_TO_MGA_RATE,
  SUPPORTED_CURRENCIES,
} from '../common/currency/currency.constants';

export const COMPANY_LOGO_KINDS = [
  'primary',
  'app',
  'invoice',
  'email',
] as const;

export type CompanyLogoKindParam = (typeof COMPANY_LOGO_KINDS)[number];

export const COMPANY_LOGO_GED_DOCUMENT_TYPE: Record<
  CompanyLogoKindParam,
  string
> = {
  primary: 'logo_primary',
  app: 'logo_app',
  invoice: 'logo_invoice',
  email: 'logo_email',
};

export const COMPANY_LOGO_ALLOWED_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export const BYTES_PER_MEGABYTE = 1024 * 1024;
export const COMPANY_LOGO_MAX_FILE_SIZE_BYTES = 2 * BYTES_PER_MEGABYTE;
export const COMPANY_LOGO_PREVIEW_URL_TTL_SECONDS = 3600;
export const LOCAL_GED_STORAGE_SEGMENTS = ['uploads', 'ged'] as const;

export const KIND_TO_PRISMA: Record<CompanyLogoKindParam, CompanyLogoKind> = {
  primary: 'PRIMARY',
  app: 'APP',
  invoice: 'INVOICE',
  email: 'EMAIL',
};

export const PRISMA_TO_KIND: Record<CompanyLogoKind, CompanyLogoKindParam> = {
  PRIMARY: 'primary',
  APP: 'app',
  INVOICE: 'invoice',
  EMAIL: 'email',
};
