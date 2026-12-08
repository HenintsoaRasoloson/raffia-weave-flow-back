export const SUPPORTED_CURRENCIES = ['MGA', 'EUR'] as const;

export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

export const DEFAULT_CURRENCY: CurrencyCode = 'MGA';

export const DEFAULT_EUR_TO_MGA_RATE = 5000;
