export const CACHE_KEYS = {
  companySettings: 'company-settings:v1',
  dashboard: (days: number) => `dashboard:v3:${days}`,
  dashboardKpis: (days: number) => `dashboard:kpis:v3:${days}`,
  dashboardQueue: 'dashboard:queue:v1',
} as const;

export const CACHE_TTL_MS = {
  companySettings: 120_000,
  dashboard: 30_000,
} as const;
