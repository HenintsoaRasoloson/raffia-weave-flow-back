import { InvoiceStatus } from '../generated/prisma/client';
import { INVOICE_RECEIVABLE_STATUSES } from '../common/domain/invoice-status.constants';
import type { ProductionOrder } from './dto/dashboard.dto';

export const PLANNING_DEFAULT_DAYS_BACK = 15;
export const PLANNING_DEFAULT_DAYS_AHEAD = 90;
export const PLANNING_EVENTS_LIMIT = 500;

export const PRODUCTION_ACTIVE_STATUSES = [
  'PLANNED',
  'PREPARATION',
  'IN_PROGRESS',
] as const;
export const DELIVERY_PENDING_STATUSES = [
  'PLANNED',
  'PREPARING',
  'IN_TRANSIT',
] as const;
export const INVOICE_OPEN_STATUSES: InvoiceStatus[] = [
  InvoiceStatus.DRAFT,
  ...INVOICE_RECEIVABLE_STATUSES,
];
export const INVOICE_PENDING_STATUSES = ['DRAFT', 'ISSUED'] as const;
export const SALES_TO_PROCESS_STATUSES = ['QUOTE', 'TO_PROCESS'] as const;
export const LOW_STOCK_THRESHOLD = 50;
export const QUEUE_ITEM_LIMIT = 8;
export const PRODUCT_CRITICAL_STOCK = 1;

export const PRODUCTION_STATUS_LABELS: Record<
  string,
  ProductionOrder['status']
> = {
  PLANNED: 'Planifié',
  PREPARATION: 'Préparation',
  IN_PROGRESS: 'En cours',
  COMPLETED: 'Terminé',
  CANCELLED: 'Terminé',
};

export const SALES_ORDER_STATUS_LABELS: Record<string, string> = {
  QUOTE: 'Devis',
  TO_PROCESS: 'À traiter',
  IN_PRODUCTION: 'En production',
  PREPARING: 'Préparation',
  SHIPPED: 'Expédiée',
  DELIVERED: 'Livrée',
  INVOICED: 'Facturée',
  CANCELLED: 'Annulée',
};
