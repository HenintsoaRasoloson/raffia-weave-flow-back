import { ProductStatus } from '../generated/prisma/client';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { CACHE_KEYS, CACHE_TTL_MS } from '../common/cache/cache-keys';
import { formatMoneyLabel } from '../common/currency/currency.util';
import { PrismaService } from '../prisma/prisma.service';
import {
  DELIVERY_PENDING_STATUSES,
  PRODUCT_CRITICAL_STOCK,
  PRODUCTION_ACTIVE_STATUSES,
  QUEUE_ITEM_LIMIT,
  SALES_TO_PROCESS_STATUSES,
  INVOICE_OPEN_STATUSES,
} from './dashboard.constants';
import {
  formatShortDate,
  getCompanyCurrency,
  startOfToday,
} from './dashboard.util';
import {
  WorkshopQueueDto,
  WorkshopQueueItem,
  WorkshopQueueLane,
} from './dto/dashboard.dto';

@Injectable()
export class DashboardWorkshopQueueService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  async getWorkshopQueue(): Promise<WorkshopQueueDto> {
    const cached = await this.cache.get<WorkshopQueueDto>(
      CACHE_KEYS.dashboardQueue,
    );
    if (cached) {
      return cached;
    }

    const today = startOfToday();
    const currency = await getCompanyCurrency(this.prisma);

    const [
      toProcessCount,
      toProcessRows,
      toProduceCount,
      toProduceRows,
      toProduceOverdue,
      toDeliverCount,
      toDeliverRows,
      toDeliverOverdue,
      toCollectCount,
      toCollectRows,
      toCollectOverdue,
      criticalProductsCount,
      criticalProductRows,
      componentRows,
      productCount,
    ] = await Promise.all([
      this.prisma.salesOrder.count({
        where: { status: { in: [...SALES_TO_PROCESS_STATUSES] } },
      }),
      this.prisma.salesOrder.findMany({
        where: { status: { in: [...SALES_TO_PROCESS_STATUSES] } },
        orderBy: { orderDate: 'asc' },
        take: QUEUE_ITEM_LIMIT,
        include: { client: { select: { name: true } } },
      }),
      this.prisma.productionOrder.count({
        where: { status: { in: [...PRODUCTION_ACTIVE_STATUSES] } },
      }),
      this.prisma.productionOrder.findMany({
        where: { status: { in: [...PRODUCTION_ACTIVE_STATUSES] } },
        orderBy: [{ endDate: 'asc' }, { createdAt: 'asc' }],
        take: QUEUE_ITEM_LIMIT,
        include: { product: { select: { name: true, ref: true } } },
      }),
      this.prisma.productionOrder.count({
        where: {
          status: { in: [...PRODUCTION_ACTIVE_STATUSES] },
          endDate: { lt: today },
        },
      }),
      this.prisma.delivery.count({
        where: { status: { in: [...DELIVERY_PENDING_STATUSES] } },
      }),
      this.prisma.delivery.findMany({
        where: { status: { in: [...DELIVERY_PENDING_STATUSES] } },
        orderBy: { eta: 'asc' },
        take: QUEUE_ITEM_LIMIT,
        include: { client: { select: { name: true } } },
      }),
      this.prisma.delivery.count({
        where: {
          status: { in: [...DELIVERY_PENDING_STATUSES] },
          eta: { lt: today },
        },
      }),
      this.prisma.invoice.count({
        where: {
          status: { in: [...INVOICE_OPEN_STATUSES] },
          type: { not: 'CREDIT_NOTE' },
        },
      }),
      this.prisma.invoice.findMany({
        where: {
          status: { in: [...INVOICE_OPEN_STATUSES] },
          type: { not: 'CREDIT_NOTE' },
        },
        orderBy: [{ dueDate: 'asc' }, { issueDate: 'asc' }],
        take: QUEUE_ITEM_LIMIT,
        include: { client: { select: { name: true } } },
      }),
      this.prisma.invoice.count({
        where: {
          status: { in: [...INVOICE_OPEN_STATUSES] },
          type: { not: 'CREDIT_NOTE' },
          dueDate: { lt: today },
        },
      }),
      this.prisma.product.count({
        where: {
          status: { not: ProductStatus.ARCHIVED },
          OR: [
            { stockOnHand: { lte: PRODUCT_CRITICAL_STOCK } },
            { status: { in: ['LOW_STOCK', 'OUT_OF_STOCK'] } },
          ],
        },
      }),
      this.prisma.product.findMany({
        where: {
          status: { not: ProductStatus.ARCHIVED },
          OR: [
            { stockOnHand: { lte: PRODUCT_CRITICAL_STOCK } },
            { status: { in: ['LOW_STOCK', 'OUT_OF_STOCK'] } },
          ],
        },
        orderBy: { stockOnHand: 'asc' },
        take: QUEUE_ITEM_LIMIT,
        select: {
          id: true,
          ref: true,
          name: true,
          stockOnHand: true,
          status: true,
        },
      }),
      this.prisma.component.findMany({
        orderBy: { stockQty: 'asc' },
        take: 40,
        select: {
          id: true,
          ref: true,
          name: true,
          stockQty: true,
          minQty: true,
          unit: true,
        },
      }),
      this.prisma.product.count({
        where: { status: { not: ProductStatus.ARCHIVED } },
      }),
    ]);

    const criticalComponents = componentRows.filter(
      (component) => Number(component.stockQty) <= Number(component.minQty),
    );
    const productSlots = Math.min(criticalProductRows.length, QUEUE_ITEM_LIMIT);
    const componentSlots = Math.max(0, QUEUE_ITEM_LIMIT - productSlots);
    const stockItems: WorkshopQueueItem[] = [
      ...criticalProductRows.slice(0, productSlots).map((product) => {
        const status =
          product.stockOnHand <= 0 ? 'OUT_OF_STOCK' : String(product.status);
        return {
          id: product.id,
          kind: 'product' as const,
          title: product.name,
          subtitle: product.ref,
          status,
          meta: `stock ${product.stockOnHand}`,
          dueDate: null,
          overdue: product.stockOnHand <= 0,
          qty: product.stockOnHand,
          amount: null,
        };
      }),
      ...criticalComponents.slice(0, componentSlots).map((component) => ({
        id: component.id,
        kind: 'component' as const,
        title: component.name,
        subtitle: component.ref,
        status: 'LOW_STOCK',
        meta: `${Number(component.stockQty)} ${String(component.unit).toLowerCase()} · min ${Number(component.minQty)}`,
        dueDate: null,
        overdue: true,
        qty: Number(component.stockQty),
        amount: null,
      })),
    ];

    const toProcess: WorkshopQueueLane = {
      count: toProcessCount,
      items: toProcessRows.map((order) => ({
        id: order.id,
        kind: 'salesOrder' as const,
        title: order.orderNumber,
        subtitle: `${order.client?.name ?? 'Client inconnu'} · ${order.orderType}`,
        status: String(order.status),
        meta: formatMoneyLabel(
          Number(order.totalTtc ?? 0),
          order.currency ?? currency,
        ),
        dueDate: order.orderDate.toISOString(),
        overdue: false,
        qty: null,
        amount: formatMoneyLabel(
          Number(order.totalTtc ?? 0),
          order.currency ?? currency,
        ),
      })),
    };

    const toProduce: WorkshopQueueLane = {
      count: toProduceCount,
      items: toProduceRows.map((order) => {
        const overdue = Boolean(order.endDate && order.endDate < today);
        return {
          id: order.id,
          kind: 'productionOrder' as const,
          title: order.orderNumber,
          subtitle: order.product.name,
          status: String(order.status),
          meta: `${order.quantity} pcs${order.endDate ? ` · ${formatShortDate(order.endDate)}` : ''}`,
          dueDate: order.endDate?.toISOString() ?? null,
          overdue,
          qty: order.quantity,
          amount: null,
        };
      }),
    };

    const toDeliver: WorkshopQueueLane = {
      count: toDeliverCount,
      items: toDeliverRows.map((delivery) => {
        const overdue = Boolean(delivery.eta && delivery.eta < today);
        return {
          id: delivery.id,
          kind: 'delivery' as const,
          title: delivery.deliveryNumber,
          subtitle: delivery.client.name,
          status: String(delivery.status),
          meta: delivery.eta ? formatShortDate(delivery.eta) : 'ETA —',
          dueDate: delivery.eta?.toISOString() ?? null,
          overdue,
          qty: null,
          amount: null,
        };
      }),
    };

    const toCollect: WorkshopQueueLane = {
      count: toCollectCount,
      items: toCollectRows.map((invoice) => {
        const remaining = Math.max(
          0,
          Number(invoice.totalTtc ?? 0) - Number(invoice.paidAmount ?? 0),
        );
        const overdue = Boolean(invoice.dueDate && invoice.dueDate < today);
        return {
          id: invoice.id,
          kind: 'invoice' as const,
          title: invoice.invoiceNumber,
          subtitle: invoice.client.name,
          status: String(invoice.status),
          meta: formatMoneyLabel(remaining, invoice.currency ?? currency),
          dueDate: invoice.dueDate?.toISOString() ?? null,
          overdue,
          qty: null,
          amount: formatMoneyLabel(remaining, invoice.currency ?? currency),
        };
      }),
    };

    const criticalStock: WorkshopQueueLane = {
      count: criticalProductsCount + criticalComponents.length,
      items: stockItems,
    };

    const queue: WorkshopQueueDto = {
      toProcess,
      toProduce,
      toDeliver,
      toCollect,
      criticalStock,
      productCount,
      overdueCount: toProduceOverdue + toDeliverOverdue + toCollectOverdue,
    };

    await this.cache.set(
      CACHE_KEYS.dashboardQueue,
      queue,
      CACHE_TTL_MS.dashboard,
    );
    return queue;
  }
}
