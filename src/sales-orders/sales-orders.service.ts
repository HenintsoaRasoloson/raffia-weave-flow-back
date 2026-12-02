import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import type { Prisma } from '../generated/prisma/client';
import {
  ClientType,
  ProductOwnership,
  SalesOrderStatus,
} from '../generated/prisma/client';
import { ListQueryDto } from '../common/dto/list-query.dto';
import { enumWhere } from '../common/prisma/enum-filter.util';
import {
  dateFieldWhere,
  optionalEquals,
} from '../common/query/date-range.util';
import { buildFrenchTextSearchOr } from '../common/query/search.util';
import { resolveOrderBy } from '../common/query/sort.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit.service';
import { buildFieldChanges } from '../common/audit.util';
import { NotificationsService } from '../notifications/notifications.service';
import {
  compressBufferIfNeeded,
  decompressBufferIfNeeded,
} from '../ged/compression.util';
import { DEFAULT_GED_BUCKET_RAW } from '../ged/ged.constants';
import { GedPathsService } from '../ged/ged-paths.service';
import { MinioService } from '../ged/minio.service';
import { DocumentReferenceService } from '../common/document-reference/document-reference.service';
import type { PrismaTransactionClient } from '../common/document-reference/document-reference.service';
import { SALES_ORDER_STATUS_TRANSITIONS } from '../common/domain/sales-order-status.transitions';
import { ProductsService } from '../products/products.service';
import {
  CreateSalesOrderDto,
  CreateSalesOrderItemDto,
} from './dto/create-sales-order.dto';
import { UploadBatDocumentDto } from './dto/upload-bat-document.dto';
import { UpdateSalesOrderStatusDto } from './dto/update-sales-order-status.dto';
import { UpdateSalesOrderDto } from './dto/update-sales-order.dto';

const SALES_ORDER_PREFIX = 'CMD';
const SALES_ORDER_SORT_FIELDS = [
  'orderDate',
  'createdAt',
  'totalTtc',
  'orderNumber',
] as const;

@Injectable()
export class SalesOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly minioService: MinioService,
    private readonly gedPathsService: GedPathsService,
    private readonly documentReferenceService: DocumentReferenceService,
    private readonly productsService: ProductsService,
  ) {}

  async findAll(query: ListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const textOr = await buildFrenchTextSearchOr(this.prisma, {
      term: query.q,
      scalarFields: ['orderNumber'],
      relations: [
        { table: 'Client', columns: ['name'], foreignKey: 'clientId' },
      ],
    });
    const where: Prisma.SalesOrderWhereInput = {
      ...enumWhere('status', query.status, SalesOrderStatus),
      ...enumWhere('orderType', query.type, ClientType),
      ...optionalEquals('clientId', query.clientId),
      ...dateFieldWhere('orderDate', query.dateFrom, query.dateTo),
      ...(textOr ? { OR: textOr } : {}),
    };

    return this.prisma.$transaction(async (tx) => {
      const [items, total] = await Promise.all([
        tx.salesOrder.findMany({
          where,
          include: {
            client: true,
            items: {
              include: {
                product: { select: { ref: true } },
                variant: { select: { sku: true } },
              },
            },
            invoices: true,
            deliveries: true,
          },
          orderBy: resolveOrderBy(query, SALES_ORDER_SORT_FIELDS, 'orderDate'),
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.salesOrder.count({ where }),
      ]);

      return { items, total, page, pageSize };
    });
  }

  async countByStatus(): Promise<{ counts: Record<string, number> }> {
    const groups = await this.prisma.salesOrder.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts = Object.fromEntries(
      Object.values(SalesOrderStatus).map((status) => [status, 0]),
    ) as Record<string, number>;
    for (const group of groups) {
      counts[group.status] = group._count._all;
    }
    return { counts };
  }

  async findOne(id: string) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id },
      include: {
        client: true,
        items: {
          include: {
            product: { select: { ref: true } },
            variant: { select: { sku: true } },
          },
        },
        invoices: true,
        deliveries: true,
        productionOrders: true,
        batDocuments: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!order) {
      throw new NotFoundException('Commande introuvable');
    }
    return order;
  }

  async listBatDocuments(salesOrderId: string) {
    await this.ensureSalesOrderExists(salesOrderId);
    return this.prisma.batDocument
      .findMany({
        where: { salesOrderId },
        orderBy: { createdAt: 'desc' },
      })
      .then((items) =>
        items.map((item) => ({
          ...item,
          version: this.extractVersion(item.objectKey ?? item.storagePath),
        })),
      );
  }

  async deleteBatDocument(salesOrderId: string, documentId: string) {
    const document = await this.prisma.batDocument.findFirst({
      where: { id: documentId, salesOrderId },
    });
    if (!document) {
      throw new NotFoundException('Document BAT introuvable');
    }

    await this.removeStoredObject(document);
    await this.prisma.batDocument.delete({ where: { id: documentId } });

    return { id: documentId, deleted: true };
  }

  async replaceBatDocument(
    salesOrderId: string,
    documentId: string,
    file: Express.Multer.File,
    userId?: string,
  ) {
    const existing = await this.prisma.batDocument.findFirst({
      where: { id: documentId, salesOrderId },
    });
    if (!existing) {
      throw new NotFoundException('Document BAT introuvable');
    }
    if (!file) {
      throw new BadRequestException('Aucun fichier BAT reçu.');
    }

    const nextVersion =
      this.extractVersion(existing.objectKey ?? existing.storagePath) + 1;

    const created = await this.uploadBatDocument(
      salesOrderId,
      { kind: existing.kind },
      file,
      userId,
      { version: nextVersion },
    );

    return {
      replacedDocumentId: documentId,
      newDocumentId: created.id,
      version: nextVersion,
      document: created,
    };
  }

  async uploadBatDocument(
    salesOrderId: string,
    dto: UploadBatDocumentDto,
    file: Express.Multer.File,
    userId?: string,
    options?: { version?: number },
  ) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id: salesOrderId },
      select: { id: true, batRequired: true, referenceLevel: true },
    });
    if (!order) {
      throw new NotFoundException('Commande introuvable');
    }
    if (!order.batRequired) {
      throw new BadRequestException(
        'Cette commande ne nécessite pas de BAT (batRequired = false).',
      );
    }
    if (!file) {
      throw new BadRequestException('Aucun fichier BAT reçu.');
    }

    const { buffer: storedBuffer, algo } = compressBufferIfNeeded(
      file.buffer,
      file.mimetype,
    );
    const objectKey = this.gedPathsService.buildObjectKey({
      domain: 'sales',
      entityType: 'sales-order',
      entityId: salesOrderId,
      documentType: `bat-${dto.kind.toLowerCase()}`,
      originalFileName: file.originalname,
      version: options?.version,
    });

    let bucket: string | null = null;
    let persistedObjectKey: string | null = null;
    let storagePath: string | null = null;

    if (this.minioService.isEnabled()) {
      bucket = DEFAULT_GED_BUCKET_RAW;
      persistedObjectKey = objectKey;
      await this.minioService.putObject({
        bucket,
        key: objectKey,
        body: storedBuffer,
        contentType: file.mimetype,
        contentEncoding: algo === 'GZIP' ? 'gzip' : undefined,
      });
    } else {
      storagePath = join(process.cwd(), 'uploads', 'ged', objectKey);
      await mkdir(dirname(storagePath), { recursive: true });
      await writeFile(storagePath, storedBuffer);
    }

    return this.prisma.batDocument.create({
      data: {
        salesOrderId,
        referenceLevel: order.referenceLevel,
        kind: dto.kind,
        originalName: file.originalname,
        mimeType: file.mimetype,
        bucket,
        objectKey: persistedObjectKey,
        storagePath,
        originalSize: file.size,
        compressedSize: storedBuffer.length,
        compressionAlgo: algo,
        uploadedById: userId,
      },
    });
  }

  async getBatDocumentBinary(salesOrderId: string, documentId: string) {
    const document = await this.prisma.batDocument.findFirst({
      where: { id: documentId, salesOrderId },
    });
    if (!document) {
      throw new NotFoundException('Document BAT introuvable');
    }

    let storedBuffer: Buffer;
    if (
      document.bucket &&
      document.objectKey &&
      this.minioService.isEnabled()
    ) {
      storedBuffer = await this.minioService.getObjectAsBuffer({
        bucket: document.bucket,
        key: document.objectKey,
      });
    } else if (document.storagePath) {
      storedBuffer = await readFile(document.storagePath);
    } else {
      throw new NotFoundException('Fichier BAT indisponible');
    }

    return {
      originalName: document.originalName,
      mimeType: document.mimeType,
      buffer: decompressBufferIfNeeded(storedBuffer, document.compressionAlgo),
    };
  }

  async create(dto: CreateSalesOrderDto, userId?: string) {
    const taxRate = dto.taxRate ?? 20;
    const items = dto.items ?? [];

    const client = await this.prisma.client.findUnique({
      where: { id: dto.clientId },
      select: { id: true, type: true },
    });
    if (!client) {
      throw new NotFoundException('Client introuvable');
    }

    const orderType = dto.orderType ?? client.type;
    if (dto.orderType && dto.orderType !== client.type) {
      throw new BadRequestException(
        `orderType (${dto.orderType}) incompatible avec le type client (${client.type})`,
      );
    }

    for (const item of items) {
      if (item.newProduct && item.productId) {
        throw new BadRequestException(
          `Ligne "${item.description}": fournir productId OU newProduct, pas les deux`,
        );
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const preparedItems = await this.prepareOrderItems(tx, {
        clientId: client.id,
        orderType,
        items,
      });

      const totalHt = preparedItems.reduce(
        (sum, item) => sum + item.quantity * item.unitPriceHt,
        0,
      );
      const totalTtc = totalHt * (1 + taxRate / 100);

      let referenceLevel: number;
      let orderNumber: string;

      if (dto.orderNumber?.trim()) {
        const parsed = this.documentReferenceService.parseReferenceNumber(
          SALES_ORDER_PREFIX,
          dto.orderNumber,
          'de commande',
        );
        referenceLevel = parsed.level;
        orderNumber = parsed.number;
      } else {
        referenceLevel =
          await this.documentReferenceService.allocateNextReferenceLevel(tx);
        orderNumber = this.documentReferenceService.buildReferenceNumber(
          SALES_ORDER_PREFIX,
          referenceLevel,
        );
      }

      return tx.salesOrder.create({
        data: {
          orderNumber,
          referenceLevel,
          clientId: dto.clientId,
          orderType,
          status: dto.status ?? SalesOrderStatus.TO_PROCESS,
          orderDate: new Date(dto.orderDate),
          taxRate,
          totalHt,
          totalTtc,
          currency: dto.currency ?? 'MGA',
          notes: dto.notes,
          batRequired: dto.batRequired ?? false,
          items: {
            create: preparedItems.map((item) => {
              const lineTotalHt = item.quantity * item.unitPriceHt;
              return {
                referenceLevel,
                description: item.description,
                quantity: item.quantity,
                unitPriceHt: item.unitPriceHt,
                taxRate: item.taxRate ?? taxRate,
                lineTotalHt,
                productId: item.productId,
                variantId: item.variantId,
              };
            }),
          },
        },
        include: {
          items: {
            include: {
              product: { select: { ref: true } },
              variant: { select: { sku: true } },
            },
          },
          client: true,
        },
      });
    });

    if (userId) {
      await this.auditService.log({
        entityType: 'SalesOrder',
        entityId: created.id,
        action: 'SALES_ORDER_CREATED',
        userId,
        changes: {
          orderNumber: { after: created.orderNumber },
          status: { after: dto.status ?? 'TO_PROCESS' },
          orderType: { after: orderType },
          totalTtc: { after: Number(created.totalTtc) },
        },
      });
    }

    // Notifier les rôles concernés (dont le financier pour créer la proforma)
    await this.notificationsService.notifyRoles(
      ['GERANT', 'RESPONSABLE_GENERAL', 'RESPONSABLE_FINANCIER_STOCKS'],
      {
        type: 'sales_order_created',
        title: 'Nouvelle commande client',
        message: `Commande ${created.orderNumber} - ${created.client?.name ?? 'Client'} (${Number(created.totalTtc).toFixed(2)} ${created.currency ?? 'MGA'})`,
        data: {
          orderId: created.id,
          orderNumber: created.orderNumber,
          clientName: created.client?.name,
          totalTtc: Number(created.totalTtc),
        },
        actionUrl: `/sales-orders/${created.id}`,
        priority: 'normal',
      },
    );

    return created;
  }

  async update(id: string, dto: UpdateSalesOrderDto, userId?: string) {
    const current = await this.prisma.salesOrder.findUnique({
      where: { id },
      select: {
        status: true,
        orderType: true,
        taxRate: true,
        notes: true,
        batRequired: true,
        currency: true,
        clientId: true,
      },
    });

    const updated = await this.prisma.$transaction(async (tx) => {
      const data: Prisma.SalesOrderUpdateInput = {
        ...(dto.clientId !== undefined ? { clientId: dto.clientId } : {}),
        ...(dto.orderType !== undefined ? { orderType: dto.orderType } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.taxRate !== undefined ? { taxRate: dto.taxRate } : {}),
        ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.batRequired !== undefined
          ? { batRequired: dto.batRequired }
          : {}),
      };

      if (dto.orderNumber !== undefined) {
        const parsed = this.documentReferenceService.parseReferenceNumber(
          SALES_ORDER_PREFIX,
          dto.orderNumber,
          'de commande',
        );
        data.orderNumber = parsed.number;
        data.referenceLevel = parsed.level;
      }
      if (dto.orderDate) {
        data.orderDate = new Date(dto.orderDate);
      }

      const updated = await tx.salesOrder.update({
        where: { id },
        data,
      });

      if (
        data.referenceLevel !== undefined &&
        typeof data.referenceLevel === 'number'
      ) {
        const referenceLevel = data.referenceLevel;
        await tx.salesOrderItem.updateMany({
          where: { salesOrderId: id },
          data: { referenceLevel },
        });
        await tx.batDocument.updateMany({
          where: { salesOrderId: id },
          data: { referenceLevel },
        });
      }

      return updated;
    });

    if (userId && current) {
      const changes = buildFieldChanges(
        {
          status: current.status,
          orderType: current.orderType,
          taxRate: current.taxRate,
          notes: current.notes,
          batRequired: current.batRequired,
          currency: current.currency,
          clientId: current.clientId,
        },
        {
          status: updated.status,
          orderType: updated.orderType,
          taxRate: updated.taxRate,
          notes: updated.notes,
          batRequired: updated.batRequired,
          currency: updated.currency,
          clientId: updated.clientId,
        },
      );
      if (changes) {
        await this.auditService.log({
          entityType: 'SalesOrder',
          entityId: id,
          action: 'SALES_ORDER_UPDATED',
          userId,
          changes,
        });
      }
    }

    return updated;
  }

  async updateStatus(
    id: string,
    dto: UpdateSalesOrderStatusDto,
    userId?: string,
  ) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id },
      select: { status: true, batRequired: true, batApprovedAt: true },
    });
    if (!order) {
      throw new NotFoundException('Commande introuvable');
    }

    const allowedTransitions = SALES_ORDER_STATUS_TRANSITIONS;
    const current = order.status;
    const next = dto.status;
    if (!allowedTransitions[current]?.includes(next)) {
      throw new BadRequestException(
        `Transition invalide: ${current} -> ${next}`,
      );
    }

    // Bloquer le lancement en production si le BAT est requis mais pas encore approuvé
    if (next === 'IN_PRODUCTION' && order.batRequired && !order.batApprovedAt) {
      throw new BadRequestException(
        'Le BAT (Bon à Tirer) doit être approuvé par le client avant de lancer la production.',
      );
    }

    const updated = await this.prisma.salesOrder.update({
      where: { id },
      data: { status: next },
    });

    if (userId) {
      await this.auditService.log({
        entityType: 'SalesOrder',
        entityId: id,
        action: 'SALES_ORDER_STATUS_CHANGED',
        userId,
        changes: { status: { before: current, after: next } },
      });
    }

    return updated;
  }

  async sendBat(id: string, userId?: string) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id },
      select: { batRequired: true, batSentAt: true },
    });
    if (!order) throw new NotFoundException('Commande introuvable');
    if (!order.batRequired) {
      throw new BadRequestException(
        'Cette commande ne nécessite pas de BAT (batRequired = false).',
      );
    }
    const updated = await this.prisma.salesOrder.update({
      where: { id },
      data: { batSentAt: new Date() },
    });

    if (userId) {
      await this.auditService.log({
        entityType: 'SalesOrder',
        entityId: id,
        action: 'SALES_ORDER_BAT_SENT',
        userId,
      });
    }

    return updated;
  }

  async approveBat(id: string, userId?: string) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id },
      select: { batRequired: true, batSentAt: true, batApprovedAt: true },
    });
    if (!order) throw new NotFoundException('Commande introuvable');
    if (!order.batRequired) {
      throw new BadRequestException('Cette commande ne nécessite pas de BAT.');
    }
    if (!order.batSentAt) {
      throw new BadRequestException(
        "Le BAT n'a pas encore été envoyé au client. Utilisez d'abord /bat-send.",
      );
    }
    if (order.batApprovedAt) {
      throw new BadRequestException('Le BAT a déjà été approuvé.');
    }
    const updated = await this.prisma.salesOrder.update({
      where: { id },
      data: { batApprovedAt: new Date() },
    });

    if (userId) {
      await this.auditService.log({
        entityType: 'SalesOrder',
        entityId: id,
        action: 'SALES_ORDER_BAT_APPROVED',
        userId,
      });
    }

    return updated;
  }

  remove(id: string) {
    return this.prisma.salesOrder.delete({ where: { id } });
  }

  private async prepareOrderItems(
    tx: PrismaTransactionClient,
    input: {
      clientId: string;
      orderType: 'B2B' | 'B2C';
      items: CreateSalesOrderItemDto[];
    },
  ): Promise<
    Array<CreateSalesOrderItemDto & { unitPriceHt: number; productId?: string }>
  > {
    const prepared: Array<
      CreateSalesOrderItemDto & { unitPriceHt: number; productId?: string }
    > = [];

    for (const item of input.items) {
      let productId = item.productId;
      let variantId = item.variantId;

      if (item.newProduct) {
        const createdProduct = await this.productsService.createInTransaction(
          tx,
          {
            ...item.newProduct,
            ownership: ProductOwnership.CLIENT,
            ownerClientId: input.clientId,
          },
        );
        productId = createdProduct.id;
        if (!variantId && createdProduct.variants.length === 1) {
          variantId = createdProduct.variants[0].id;
        }
      }

      if (productId) {
        await this.assertProductUsableOnOrder(tx, productId, input.clientId);
      }

      const priced = await this.resolveOrderItemPrice(tx, {
        clientId: input.clientId,
        orderType: input.orderType,
        item: { ...item, productId, variantId, newProduct: undefined },
      });

      prepared.push(priced);
    }

    return prepared;
  }

  private async assertProductUsableOnOrder(
    tx: PrismaTransactionClient,
    productId: string,
    orderClientId: string,
  ) {
    const product = await tx.product.findUnique({
      where: { id: productId },
      select: { id: true, ownership: true, ownerClientId: true, ref: true },
    });
    if (!product) {
      throw new NotFoundException(`Produit introuvable: ${productId}`);
    }
    if (product.ownership === ProductOwnership.COMPANY) {
      return;
    }
    if (product.ownerClientId !== orderClientId) {
      throw new BadRequestException(
        `Le modèle client ${product.ref} n'appartient pas au client de la commande`,
      );
    }
  }

  private async resolveOrderItemPrice(
    tx: PrismaTransactionClient,
    input: {
      clientId: string;
      orderType: 'B2B' | 'B2C';
      item: CreateSalesOrderItemDto;
    },
  ): Promise<CreateSalesOrderItemDto & { unitPriceHt: number }> {
    const { item } = input;

    if (item.unitPriceHt !== undefined && item.unitPriceHt !== null) {
      return { ...item, unitPriceHt: item.unitPriceHt };
    }

    if (!item.variantId && !item.productId) {
      throw new BadRequestException(
        `Ligne "${item.description}": fournir unitPriceHt ou productId/variantId`,
      );
    }

    if (input.orderType === 'B2C') {
      const catalogPrice = await this.resolveCatalogPrice(
        tx,
        item.productId,
        item.variantId,
      );
      return { ...item, unitPriceHt: catalogPrice };
    }

    // B2B: accord variante obligatoire, sinon prix manuel requis
    if (!item.variantId) {
      throw new BadRequestException(
        `Ligne "${item.description}": B2B sans prix manuel requiert variantId (accord tarifaire)`,
      );
    }

    const agreement = await tx.clientVariantPrice.findUnique({
      where: {
        clientId_variantId: {
          clientId: input.clientId,
          variantId: item.variantId,
        },
      },
      select: { agreedPriceHt: true },
    });

    if (!agreement) {
      throw new BadRequestException(
        `Ligne "${item.description}": aucun accord tarifaire B2B pour cette variante. Fournir unitPriceHt manuellement.`,
      );
    }

    return { ...item, unitPriceHt: Number(agreement.agreedPriceHt) };
  }

  private async resolveCatalogPrice(
    tx: PrismaTransactionClient | PrismaService,
    productId?: string,
    variantId?: string,
  ): Promise<number> {
    if (variantId) {
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        select: {
          priceOverride: true,
          productId: true,
          product: { select: { basePrice: true } },
        },
      });
      if (!variant) {
        throw new NotFoundException(`Variante introuvable: ${variantId}`);
      }
      if (productId && variant.productId !== productId) {
        throw new BadRequestException(
          `Variante ${variantId} incompatible avec productId ${productId}`,
        );
      }
      return Number(variant.priceOverride ?? variant.product.basePrice);
    }

    if (!productId) {
      throw new BadRequestException('productId ou variantId requis');
    }

    const product = await tx.product.findUnique({
      where: { id: productId },
      select: { basePrice: true },
    });
    if (!product) {
      throw new NotFoundException(`Produit introuvable: ${productId}`);
    }
    return Number(product.basePrice);
  }

  private async ensureSalesOrderExists(salesOrderId: string) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id: salesOrderId },
      select: { id: true },
    });
    if (!order) {
      throw new NotFoundException('Commande introuvable');
    }
  }

  private extractVersion(pathLike?: string | null): number {
    if (!pathLike) return 1;
    const match = pathLike.match(/\/v(\d+)\//);
    return match ? Number(match[1]) : 1;
  }

  private async removeStoredObject(document: {
    bucket: string | null;
    objectKey: string | null;
    storagePath: string | null;
  }) {
    if (
      document.bucket &&
      document.objectKey &&
      this.minioService.isEnabled()
    ) {
      await this.minioService.removeObject({
        bucket: document.bucket,
        key: document.objectKey,
      });
      return;
    }

    if (document.storagePath) {
      await unlink(document.storagePath).catch(() => undefined);
    }
  }
}
