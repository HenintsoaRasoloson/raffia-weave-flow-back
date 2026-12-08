import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { AuditService } from '../common/audit.service';
import { CACHE_KEYS, CACHE_TTL_MS } from '../common/cache/cache-keys';
import {
  convertAmount,
  decimalToNumber,
  normalizeCurrency,
} from '../common/currency/currency.util';
import type {
  CompanyLogo,
  CompanyProfile,
  CompanySetting,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CompanyLogosService } from './company-logos.service';
import { CompanyProfilesService } from './company-profiles.service';
import { CompanySettingsRecordService } from './company-settings-record.service';
import {
  COMPANY_LOGO_KINDS,
  DEFAULT_CURRENCY,
  PRISMA_TO_KIND,
} from './company-settings.constants';
import {
  CompanyLogoSlotDto,
  CompanySettingsResponseDto,
} from './dto/company-logo-response.dto';
import {
  ConvertCurrencyQueryDto,
  ConvertCurrencyResponseDto,
} from './dto/convert-currency.dto';
import { UpdateCompanySettingsDto } from './dto/update-company-settings.dto';

const TARGET_CURRENCY_DEFAULT = 'EUR';
const PRIMARY_KIND = 'primary';
const INVOICE_KIND = 'invoice';

const UPDATABLE_SETTINGS_FIELDS = [
  'companyName',
  'siret',
  'vatNumber',
  'iban',
  'mobileMoney',
  'addressLine',
  'city',
  'postalCode',
  'country',
  'cgvText',
  'eurToMgaRate',
  'autoSendInvoices',
  'lowStockAlerts',
  'aiDecisionSupport',
  'darkMode',
] as const satisfies readonly (keyof UpdateCompanySettingsDto)[];

function pickDefinedSettings(
  dto: UpdateCompanySettingsDto,
): Prisma.CompanySettingUpdateInput {
  return Object.fromEntries(
    UPDATABLE_SETTINGS_FIELDS.filter((field) => dto[field] !== undefined).map(
      (field) => [field, dto[field]],
    ),
  );
}

@Injectable()
export class CompanySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly record: CompanySettingsRecordService,
    private readonly logos: CompanyLogosService,
    private readonly profiles: CompanyProfilesService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  async getSettings(): Promise<CompanySettingsResponseDto> {
    const cached = await this.cache.get<CompanySettingsResponseDto>(
      CACHE_KEYS.companySettings,
    );
    if (cached) {
      return cached;
    }

    const settings = await this.record.ensure();
    const logos = await this.logos.listBySettings(settings.id);
    const profiles = await this.profiles.list();
    const response = await this.toSettingsResponse(settings, logos, profiles);
    await this.cache.set(
      CACHE_KEYS.companySettings,
      response,
      CACHE_TTL_MS.companySettings,
    );
    return response;
  }

  async updateSettings(
    dto: UpdateCompanySettingsDto,
    userId?: string,
  ): Promise<CompanySettingsResponseDto> {
    const current = await this.record.ensure();

    const updated = await this.prisma.companySetting.update({
      where: { id: current.id },
      data: pickDefinedSettings(dto),
      include: { logos: true },
    });

    if (userId) {
      await this.auditService.log({
        entityType: 'CompanySetting',
        entityId: updated.id,
        action: 'COMPANY_SETTINGS_UPDATED',
        userId,
        changes: { ...(dto as object) },
      });
    }

    await this.record.invalidateCache();
    const profiles = await this.profiles.list();
    return this.toSettingsResponse(updated, updated.logos, profiles);
  }

  async convertCurrency(
    query: ConvertCurrencyQueryDto,
  ): Promise<ConvertCurrencyResponseDto> {
    const settings = await this.record.ensure();
    const rate = decimalToNumber(settings.eurToMgaRate);
    const from = normalizeCurrency(query.from ?? DEFAULT_CURRENCY);
    const to = normalizeCurrency(query.to ?? TARGET_CURRENCY_DEFAULT);

    return {
      amount: query.amount,
      from,
      convertedAmount: convertAmount(query.amount, from, to, rate),
      to,
      eurToMgaRate: rate,
    };
  }

  async resolveOfficialLogoDataUri(): Promise<string | null> {
    const profileLogo = await this.profiles.resolveDefaultLogoDataUri();
    return profileLogo ?? this.logos.resolveDataUri(INVOICE_KIND);
  }

  private async toSettingsResponse(
    settings: CompanySetting,
    logos: CompanyLogo[],
    profiles: CompanyProfile[],
  ): Promise<CompanySettingsResponseDto> {
    const responses = await Promise.all(
      logos.map(async (logo) => {
        const dto = await this.logos.toResponse(logo);
        return [PRISMA_TO_KIND[logo.kind], dto] as const;
      }),
    );
    const byKind = new Map(responses);
    const primary = byKind.get(PRIMARY_KIND) ?? null;

    const logoSlots: CompanyLogoSlotDto[] = COMPANY_LOGO_KINDS.map((kind) => {
      const logo = byKind.get(kind) ?? null;
      const fallsBackToPrimary =
        !logo && kind !== PRIMARY_KIND && primary !== null;
      return {
        kind,
        logo,
        resolved: logo ?? (kind === PRIMARY_KIND ? null : primary),
        fallsBackToPrimary,
      };
    });

    return {
      id: settings.id,
      companyName: settings.companyName,
      siret: settings.siret,
      vatNumber: settings.vatNumber,
      iban: settings.iban,
      mobileMoney: settings.mobileMoney,
      addressLine: settings.addressLine,
      city: settings.city,
      postalCode: settings.postalCode,
      country: settings.country,
      cgvText: settings.cgvText,
      defaultCurrency: settings.defaultCurrency,
      eurToMgaRate: decimalToNumber(settings.eurToMgaRate),
      autoSendInvoices: settings.autoSendInvoices,
      lowStockAlerts: settings.lowStockAlerts,
      aiDecisionSupport: settings.aiDecisionSupport,
      darkMode: settings.darkMode,
      createdAt: settings.createdAt,
      updatedAt: settings.updatedAt,
      logoSlots,
      profiles: await Promise.all(
        profiles.map((profile) => this.profiles.toResponse(profile)),
      ),
    };
  }
}
