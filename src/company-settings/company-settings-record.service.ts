import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { CACHE_KEYS } from '../common/cache/cache-keys';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEFAULT_COMPANY_NAME,
  DEFAULT_CURRENCY,
  DEFAULT_EUR_TO_MGA_RATE,
} from './company-settings.constants';

@Injectable()
export class CompanySettingsRecordService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  async ensure() {
    const existing = await this.prisma.companySetting.findFirst({
      orderBy: { createdAt: 'asc' },
    });

    if (existing) {
      return existing;
    }

    return this.prisma.companySetting.create({
      data: {
        companyName: DEFAULT_COMPANY_NAME,
        defaultCurrency: DEFAULT_CURRENCY,
        eurToMgaRate: DEFAULT_EUR_TO_MGA_RATE,
      },
    });
  }

  async invalidateCache() {
    await this.cache.del(CACHE_KEYS.companySettings);
  }
}
