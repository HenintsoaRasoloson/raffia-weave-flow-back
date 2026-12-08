import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { GedPathsService } from '../ged/ged-paths.service';
import type { MinioService } from '../ged/minio.service';
import type { PrismaService } from '../prisma/prisma.service';
import { CompanyLogoStorageService } from './company-logo-storage.service';
import { CompanyLogosService } from './company-logos.service';
import { CompanyProfilesService } from './company-profiles.service';
import { CompanySettingsRecordService } from './company-settings-record.service';
import { CompanySettingsService } from './company-settings.service';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

function buildService(
  prisma: PrismaService,
  minioService: MinioService,
  gedPathsService: GedPathsService,
  audit: never,
  cache: never,
) {
  const record = new CompanySettingsRecordService(prisma, cache);
  const storage = new CompanyLogoStorageService(minioService);
  const logos = new CompanyLogosService(
    prisma,
    gedPathsService,
    record,
    storage,
  );
  const profiles = new CompanyProfilesService(
    prisma,
    gedPathsService,
    audit,
    record,
    storage,
  );
  const settings = new CompanySettingsService(
    prisma,
    audit,
    record,
    logos,
    profiles,
    cache,
  );
  return {
    getSettings: () => settings.getSettings(),
    convertCurrency: (query: Parameters<typeof settings.convertCurrency>[0]) =>
      settings.convertCurrency(query),
    parseLogoKind: (raw: string) => logos.parseLogoKind(raw),
    deleteLogo: (kind: string) => logos.delete(kind),
    upsertLogo: (kind: string, file: Express.Multer.File, userId?: string) =>
      logos.upsert(kind, file, userId),
    resolveLogoDataUri: (kind?: Parameters<typeof logos.resolveDataUri>[0]) =>
      logos.resolveDataUri(kind),
  };
}

describe('CompanySettingsService', () => {
  const settingsRow = {
    id: 'cst1',
    companyName: 'Atelier Raphia',
    siret: null,
    vatNumber: null,
    iban: null,
    mobileMoney: null,
    addressLine: null,
    city: null,
    postalCode: null,
    country: null,
    cgvText: null,
    defaultCurrency: 'MGA',
    eurToMgaRate: 5000,
    autoSendInvoices: true,
    lowStockAlerts: true,
    aiDecisionSupport: true,
    darkMode: false,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    updatedAt: new Date('2026-07-01T00:00:00.000Z'),
  };

  const minio = {
    isEnabled: () => false,
    putObject: jest.fn(),
    getObjectAsBuffer: jest.fn(),
    removeObject: jest.fn(),
    getSignedDownloadUrl: jest
      .fn()
      .mockResolvedValue('http://localhost:9000/signed-preview'),
  } as unknown as MinioService;

  const gedPaths = {
    buildObjectKey: jest.fn(
      ({
        domain,
        entityType,
        entityId,
        documentType,
        version,
      }: {
        domain: string;
        entityType: string;
        entityId: string;
        documentType: string;
        version?: number;
      }) =>
        `${domain}/${entityType}/${entityId}/${documentType}/2026/07/15/v${version ?? 1}/file.png`,
    ),
  } as unknown as GedPathsService;

  it('parseLogoKind rejects invalid kinds', () => {
    const service = buildService(
      {} as PrismaService,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      { get: jest.fn(), set: jest.fn(), del: jest.fn() } as never,
    );
    expect(() => service.parseLogoKind('favicon')).toThrow(BadRequestException);
    expect(service.parseLogoKind('INVOICE')).toBe('invoice');
  });

  it('getSettings returns empty logo slots with fallback flags', async () => {
    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      companyProfile: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'cprof1',
          phone: null,
          email: null,
          logoOriginalName: null,
          logoMimeType: null,
          logoBucket: null,
          logoObjectKey: null,
          logoStoragePath: null,
          logoOriginalSize: null,
          logoCompressedSize: null,
          logoCompressionAlgo: null,
          createdAt: settingsRow.createdAt,
          updatedAt: settingsRow.updatedAt,
          ...data,
        })),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    const result = await service.getSettings();

    expect(result.logoSlots).toHaveLength(4);
    expect(result.logoSlots.every((s) => s.logo === null)).toBe(true);
    expect(result.logoSlots.every((s) => s.resolved === null)).toBe(true);
    expect(result.logoSlots.every((s) => s.fallsBackToPrimary === false)).toBe(
      true,
    );
    expect(result.defaultCurrency).toBe('MGA');
    expect(result.eurToMgaRate).toBe(5000);
  });

  it('getSettings returns cached payload without hitting prisma logos', async () => {
    const cached = {
      id: 'cst1',
      companyName: 'Cached',
      defaultCurrency: 'MGA',
      eurToMgaRate: 5000,
      logoSlots: [],
    };
    const prisma = {
      companySetting: { findFirst: jest.fn() },
      companyLogo: { findMany: jest.fn() },
    } as unknown as PrismaService;
    const cache = {
      get: jest.fn().mockResolvedValue(cached),
      set: jest.fn(),
      del: jest.fn(),
    };

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      cache as never,
    );
    const result = await service.getSettings();

    expect(result).toBe(cached);
    expect(prisma.companySetting.findFirst).not.toHaveBeenCalled();
    expect(prisma.companyLogo.findMany).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('convertCurrency converts MGA to EUR with company rate', async () => {
    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    const result = await service.convertCurrency({
      amount: 10000,
      from: 'MGA',
      to: 'EUR',
    });

    expect(result.convertedAmount).toBe(2);
    expect(result.eurToMgaRate).toBe(5000);
  });

  it('falls back to primary for invoice when invoice slot empty', async () => {
    const primaryLogo = {
      id: 'clg1',
      companySettingId: 'cst1',
      kind: 'PRIMARY',
      originalName: 'main.png',
      mimeType: 'image/png',
      bucket: null,
      objectKey: null,
      storagePath: '/tmp/main.png',
      originalSize: 10,
      compressedSize: 8,
      compressionAlgo: 'NONE',
      uploadedById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findMany: jest.fn().mockResolvedValue([primaryLogo]),
      },
      companyProfile: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'cprof1',
          phone: null,
          email: null,
          logoOriginalName: null,
          logoMimeType: null,
          logoBucket: null,
          logoObjectKey: null,
          logoStoragePath: null,
          logoOriginalSize: null,
          logoCompressedSize: null,
          logoCompressionAlgo: null,
          createdAt: settingsRow.createdAt,
          updatedAt: settingsRow.updatedAt,
          ...data,
        })),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    const result = await service.getSettings();
    const invoiceSlot = result.logoSlots.find((s) => s.kind === 'invoice');

    expect(invoiceSlot?.logo).toBeNull();
    expect(invoiceSlot?.resolved?.id).toBe('clg1');
    expect(invoiceSlot?.resolved?.url).toBe('/company-settings/logos/primary');
    expect(invoiceSlot?.resolved?.previewUrl).toMatch(
      /^http:\/\/localhost:3000\/company-settings\/logos\/primary$/,
    );
    expect(invoiceSlot?.fallsBackToPrimary).toBe(true);
  });

  it('emits MinIO signed previewUrl when object storage is enabled', async () => {
    const primaryLogo = {
      id: 'clg1',
      companySettingId: 'cst1',
      kind: 'PRIMARY',
      originalName: 'main.png',
      mimeType: 'image/png',
      bucket: 'ged-raw',
      objectKey: 'admin/company-setting/cst1/logo_primary/v1/file.png',
      storagePath: null,
      originalSize: 10,
      compressedSize: 8,
      compressionAlgo: 'GZIP',
      uploadedById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const minioEnabled = {
      isEnabled: () => true,
      putObject: jest.fn(),
      getObjectAsBuffer: jest.fn(),
      removeObject: jest.fn(),
      getSignedDownloadUrl: jest
        .fn()
        .mockResolvedValue('http://localhost:9000/ged-raw/preview?sig=abc'),
    } as unknown as MinioService;

    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findMany: jest.fn().mockResolvedValue([primaryLogo]),
      },
      companyProfile: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'cprof1',
          phone: null,
          email: null,
          logoOriginalName: null,
          logoMimeType: null,
          logoBucket: null,
          logoObjectKey: null,
          logoStoragePath: null,
          logoOriginalSize: null,
          logoCompressedSize: null,
          logoCompressionAlgo: null,
          createdAt: settingsRow.createdAt,
          updatedAt: settingsRow.updatedAt,
          ...data,
        })),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minioEnabled,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    const result = await service.getSettings();
    const primarySlot = result.logoSlots.find((s) => s.kind === 'primary');

    expect(primarySlot?.logo?.previewUrl).toBe(
      'http://localhost:9000/ged-raw/preview?sig=abc',
    );
    expect(minioEnabled.getSignedDownloadUrl).toHaveBeenCalledWith({
      bucket: 'ged-raw',
      key: 'admin/company-setting/cst1/logo_primary/v1/file.png',
      expiresInSeconds: 3600,
      inline: true,
    });
  });

  it('deleteLogo throws when slot empty', async () => {
    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    await expect(service.deleteLogo('email')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('buildObjectKey uses admin/company-setting/logo_* on upsert', async () => {
    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'clg-new',
            ...data,
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        ),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minio,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );
    const file = {
      originalname: 'logo.png',
      mimetype: 'image/png',
      size: 100,
      buffer: Buffer.from('fake-png'),
    } as Express.Multer.File;

    await service.upsertLogo('primary', file, 'usr1');

    expect(gedPaths.buildObjectKey).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: 'admin',
        entityType: 'company-setting',
        entityId: 'cst1',
        documentType: 'logo_primary',
        version: 1,
      }),
    );
  });

  it('resolveLogoDataUri returns null when MinIO object is missing', async () => {
    const missing = Object.assign(
      new Error('The specified key does not exist.'),
      {
        name: 'NoSuchKey',
      },
    );
    const minioEnabled = {
      isEnabled: () => true,
      putObject: jest.fn(),
      getObjectAsBuffer: jest.fn().mockRejectedValue(missing),
      removeObject: jest.fn(),
      getSignedDownloadUrl: jest.fn(),
    } as unknown as MinioService;

    const prisma = {
      companySetting: {
        findFirst: jest.fn().mockResolvedValue(settingsRow),
      },
      companyLogo: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'clg1',
            companySettingId: 'cst1',
            kind: 'INVOICE',
            originalName: 'logo.png',
            mimeType: 'image/png',
            bucket: 'ged-raw',
            objectKey: 'missing-key',
            storagePath: null,
            originalSize: 10,
            compressedSize: 10,
            compressionAlgo: 'NONE',
            uploadedById: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
    } as unknown as PrismaService;

    const service = buildService(
      prisma,
      minioEnabled,
      gedPaths,
      { log: jest.fn() } as never,
      {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
        del: jest.fn(),
      } as never,
    );

    await expect(service.resolveLogoDataUri('invoice')).resolves.toBeNull();
  });
});
