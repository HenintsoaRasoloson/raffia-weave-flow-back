import { InvoiceStatus } from '../../generated/prisma/client';

export const INVOICE_RECEIVABLE_STATUSES: InvoiceStatus[] = [
  InvoiceStatus.ISSUED,
  InvoiceStatus.SENT,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.OVERDUE,
];

export function isInvoiceReceivable(status: InvoiceStatus) {
  return INVOICE_RECEIVABLE_STATUSES.includes(status);
}
