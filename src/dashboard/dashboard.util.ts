import { DEFAULT_CURRENCY } from '../common/currency/currency.constants';
import { PrismaService } from '../prisma/prisma.service';

export function parseDateOnly(raw?: string, endOfDay: boolean = false) {
  if (!raw?.trim()) {
    return null;
  }

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  if (endOfDay) {
    date.setHours(23, 59, 59, 999);
  } else {
    date.setHours(0, 0, 0, 0);
  }

  return date;
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function startOfToday(): Date {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
}

export function formatShortDate(date: Date): string {
  return date.toLocaleDateString('fr-FR');
}

export async function getCompanyCurrency(
  prisma: PrismaService,
): Promise<string> {
  const settings = await prisma.companySetting.findFirst({
    orderBy: { createdAt: 'asc' },
    select: { defaultCurrency: true },
  });
  return settings?.defaultCurrency ?? DEFAULT_CURRENCY;
}
