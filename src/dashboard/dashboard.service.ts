import {
  DELIVERY_PENDING_STATUSES,
  INVOICE_PENDING_STATUSES,
  LOW_STOCK_THRESHOLD,
  PRODUCTION_ACTIVE_STATUSES,
  PRODUCTION_STATUS_LABELS,
  SALES_ORDER_STATUS_LABELS,
} from './dashboard.constants';
import { DashboardWorkshopQueueService } from './dashboard-workshop-queue.service';
import { getCompanyCurrency } from './dashboard.util';
import { CatalogShareStatus } from '../generated/prisma/client';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { CACHE_KEYS, CACHE_TTL_MS } from '../common/cache/cache-keys';
import {
  formatMoneyLabel,
  formatSignedMoneyLabel,
} from '../common/currency/currency.util';
import { SALES_ORDER_IN_PROGRESS_STATUSES } from '../common/domain/sales-order-status.transitions';
import { FinancialTrackingService } from '../financial-tracking/financial-tracking.service';
import { PrismaService } from '../prisma/prisma.service';
import { absoluteDelta, percentDelta, signedDelta } from './dashboard.metrics';
import {
  KpiDto,
  RevenueSeries,
  ProductionOrder,
  RecentOrder,
  Alert,
  QuickStat,
  DashboardDto,
} from './dto/dashboard.dto';

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly financialTrackingService: FinancialTrackingService,
    private readonly workshopQueueService: DashboardWorkshopQueueService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {}

  async getDashboard(days: number = 30): Promise<DashboardDto> {
    const cacheKey = CACHE_KEYS.dashboard(days);
    const cached = await this.cache.get<DashboardDto>(cacheKey);
    if (cached) {
      return cached;
    }

    const [
      kpis,
      revenueSeries,
      productionOrders,
      recentOrders,
      alerts,
      quickStats,
      queue,
    ] = await Promise.all([
      this.getKpis(days),
      this.getRevenueChart(8),
      this.getProductionOrders(),
      this.getRecentOrders(10),
      this.getAlerts(),
      this.getQuickStats(),
      this.workshopQueueService.getWorkshopQueue(),
    ]);

    const response = {
      kpis,
      revenueSeries,
      productionOrders,
      recentOrders,
      alerts,
      quickStats,
      queue,
    };
    await this.cache.set(cacheKey, response, CACHE_TTL_MS.dashboard);
    return response;
  }

  async getKpis(days: number = 30): Promise<KpiDto[]> {
    const cacheKey = CACHE_KEYS.dashboardKpis(days);
    const cached = await this.cache.get<KpiDto[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const since = new Date();
    since.setDate(since.getDate() - days);

    const previousSince = new Date(since);
    previousSince.setDate(previousSince.getDate() - days);

    const periodEnd = new Date();

    const [
      orders,
      previousOrders,
      inProgressOrders,
      previousInProgress,
      overview,
      previousOverview,
    ] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where: { createdAt: { gte: since } },
        select: { totalTtc: true },
      }),
      this.prisma.salesOrder.findMany({
        where: {
          createdAt: { gte: previousSince, lt: since },
        },
        select: { totalTtc: true },
      }),
      this.prisma.salesOrder.count({
        where: { status: { in: [...SALES_ORDER_IN_PROGRESS_STATUSES] } },
      }),
      this.prisma.salesOrder.count({
        where: {
          status: { in: [...SALES_ORDER_IN_PROGRESS_STATUSES] },
          createdAt: { lt: since },
        },
      }),
      this.financialTrackingService.getOverview({
        dateFrom: since.toISOString(),
        dateTo: periodEnd.toISOString(),
      }),
      this.financialTrackingService.getOverview({
        dateFrom: previousSince.toISOString(),
        dateTo: since.toISOString(),
      }),
    ]);

    const currentCA = orders.reduce(
      (sum, order) => sum + Number(order.totalTtc ?? 0),
      0,
    );
    const previousCA = previousOrders.reduce(
      (sum, order) => sum + Number(order.totalTtc ?? 0),
      0,
    );
    const caDelta = percentDelta(currentCA, previousCA);
    const ordersDelta = absoluteDelta(inProgressOrders, previousInProgress);

    const currentMargin = overview.margins.estimatedMarginRate;
    const previousMargin = previousOverview.margins.estimatedMarginRate;
    const marginDelta = percentDelta(currentMargin, previousMargin);

    const currency = await getCompanyCurrency(this.prisma);
    const treasury = overview.treasury.trackedBalance;
    const previousTreasury = previousOverview.treasury.trackedBalance;
    const treasuryDelta = signedDelta(treasury - previousTreasury, (value) =>
      formatSignedMoneyLabel(value, currency),
    );

    const kpis: KpiDto[] = [
      {
        label: "Chiffre d'affaires",
        value: formatMoneyLabel(currentCA, currency),
        delta: caDelta.delta,
        trend: caDelta.trend,
        hint: 'vs période précédente',
      },
      {
        label: 'Commandes en cours',
        value: inProgressOrders.toString(),
        delta: ordersDelta.delta,
        trend: ordersDelta.trend,
        hint: 'B2B + B2C',
      },
      {
        label: 'Marge moyenne',
        value: `${currentMargin.toFixed(1)}%`,
        delta: marginDelta.delta,
        trend: marginDelta.trend,
        hint: 'vs période précédente',
      },
      {
        label: 'Trésorerie',
        value: formatMoneyLabel(treasury, currency),
        delta: treasuryDelta.delta,
        trend: treasuryDelta.trend,
        hint: 'disponible',
      },
    ];
    await this.cache.set(cacheKey, kpis, CACHE_TTL_MS.dashboard);
    return kpis;
  }

  async getRevenueChart(months: number = 8): Promise<RevenueSeries[]> {
    const data: RevenueSeries[] = [];
    const monthNames = [
      'Jan',
      'Fév',
      'Mar',
      'Avr',
      'Mai',
      'Juin',
      'Juil',
      'Août',
      'Sep',
      'Oct',
      'Nov',
      'Déc',
    ];

    for (let i = months - 1; i >= 0; i--) {
      const date = new Date();
      date.setMonth(date.getMonth() - i);
      const monthStart = new Date(date.getFullYear(), date.getMonth(), 1);
      const monthEnd = new Date(
        date.getFullYear(),
        date.getMonth() + 1,
        0,
        23,
        59,
        59,
        999,
      );

      const orders = await this.prisma.salesOrder.findMany({
        where: {
          orderDate: {
            gte: monthStart,
            lte: monthEnd,
          },
        },
        select: { orderType: true, totalTtc: true },
      });

      const b2b = orders
        .filter((order) => order.orderType === 'B2B')
        .reduce((sum, order) => sum + Number(order.totalTtc ?? 0), 0);

      const b2c = orders
        .filter((order) => order.orderType === 'B2C')
        .reduce((sum, order) => sum + Number(order.totalTtc ?? 0), 0);

      data.push({
        month: monthNames[date.getMonth()],
        b2b: Math.round(b2b),
        b2c: Math.round(b2c),
      });
    }

    return data;
  }

  async getProductionOrders(): Promise<ProductionOrder[]> {
    const orders = await this.prisma.productionOrder.findMany({
      where: {
        status: { in: [...PRODUCTION_ACTIVE_STATUSES] },
      },
      include: { product: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 4,
    });

    return orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      product: order.product.name,
      qty: order.quantity,
      status: PRODUCTION_STATUS_LABELS[String(order.status)] ?? 'En cours',
      progress: order.progress,
      start: order.startDate
        ? order.startDate.toLocaleDateString('fr-FR', {
            day: 'numeric',
            month: 'short',
          })
        : '-',
      end: order.endDate
        ? order.endDate.toLocaleDateString('fr-FR', {
            day: 'numeric',
            month: 'short',
          })
        : '-',
    }));
  }

  async getRecentOrders(limit: number = 10): Promise<RecentOrder[]> {
    const currency = await getCompanyCurrency(this.prisma);
    const orders = await this.prisma.salesOrder.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        client: { select: { name: true } },
      },
    });

    return orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      client: order.client?.name ?? 'Client inconnu',
      type: order.orderType,
      date: order.orderDate.toLocaleDateString('fr-FR'),
      total: formatMoneyLabel(
        Number(order.totalTtc ?? 0),
        order.currency ?? currency,
      ),
      status:
        SALES_ORDER_STATUS_LABELS[String(order.status)] ?? String(order.status),
    }));
  }

  async getAlerts(): Promise<Alert[]> {
    const alerts: Alert[] = [];

    const behindOrders = await this.prisma.productionOrder.findMany({
      where: {
        status: { in: [...PRODUCTION_ACTIVE_STATUSES] },
        endDate: { lt: new Date() },
      },
      orderBy: { endDate: 'asc' },
      take: 1,
      select: { id: true, orderNumber: true },
    });

    if (behindOrders.length > 0) {
      alerts.push({
        id: behindOrders[0].id,
        type: 'warning',
        icon: 'AlertTriangle',
        title: 'Production derrière planning',
        message: `${behindOrders[0].orderNumber} dépasse la date prévue`,
        actionUrl: `/production/${behindOrders[0].id}`,
      });
    }

    const lowStockComponents = await this.prisma.component.findMany({
      where: {
        stockQty: { lte: LOW_STOCK_THRESHOLD },
      },
      orderBy: { stockQty: 'asc' },
      take: 1,
      select: { id: true, name: true, stockQty: true },
    });

    if (lowStockComponents.length > 0) {
      alerts.push({
        id: lowStockComponents[0].id,
        type: 'info',
        icon: 'Sparkles',
        title: 'Stock bas',
        message: `Réassortir ${lowStockComponents[0].name} — stock actuel: ${Number(lowStockComponents[0].stockQty)}.`,
        actionUrl: '/composants',
      });
    }

    const monthStart = new Date(
      new Date().getFullYear(),
      new Date().getMonth(),
      1,
    );
    const monthOrders = await this.prisma.salesOrder.findMany({
      where: { orderDate: { gte: monthStart } },
      select: { totalTtc: true },
    });

    const thisMonthCA = monthOrders.reduce(
      (sum, order) => sum + Number(order.totalTtc ?? 0),
      0,
    );

    if (thisMonthCA > 0) {
      const currency = await getCompanyCurrency(this.prisma);
      alerts.push({
        id: 'success-1',
        type: 'success',
        icon: 'TrendingUp',
        title: 'Rythme actuel',
        message: `CA mensuel: ${formatMoneyLabel(thisMonthCA, currency)}`,
        actionUrl: '/ventes',
      });
    }

    return alerts;
  }

  async getQuickStats(): Promise<QuickStat[]> {
    const [catalogCount, deliveryCount, invoiceCount, shareCount] =
      await Promise.all([
        this.prisma.product.count(),
        this.prisma.delivery.count({
          where: { status: { in: [...DELIVERY_PENDING_STATUSES] } },
        }),
        this.prisma.invoice.count({
          where: { status: { in: [...INVOICE_PENDING_STATUSES] } },
        }),
        this.prisma.catalogShare.count({
          where: {
            status: CatalogShareStatus.ACTIVE,
            expiresAt: { gt: new Date() },
          },
        }),
      ]);

    return [
      {
        to: '/catalogue',
        icon: 'Package',
        label: 'Catalogue produits',
        hint: `${catalogCount} références`,
      },
      {
        to: '/livraisons',
        icon: 'Truck',
        label: 'Livraisons à planifier',
        hint: `${deliveryCount} en attente`,
      },
      {
        to: '/facturation',
        icon: 'FileText',
        label: 'Factures à émettre',
        hint: `${invoiceCount} documents`,
      },
      {
        to: '/catalogues-partages',
        icon: 'Link2',
        label: 'Liens catalogue actifs',
        hint: `${shareCount} partages`,
      },
    ];
  }
}
