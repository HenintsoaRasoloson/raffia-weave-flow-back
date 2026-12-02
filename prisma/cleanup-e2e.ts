import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

const E2E_PREFIX = {
  CLIENT: 'E2E Client',
  PRODUCT: 'Cabas E2E',
  CATEGORY: 'E2E',
} as const;

const TRANSACTION_TIMEOUT_MS = 60_000;

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('Missing DATABASE_URL environment variable.');
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to clean E2E data in production.');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

async function cleanSales(tx: Tx) {
  const e2eClient = { name: { startsWith: E2E_PREFIX.CLIENT } };
  const orderIds = ids(
    await tx.salesOrder.findMany({
      where: { client: e2eClient },
      select: { id: true },
    }),
  );
  const invoiceIds = ids(
    await tx.invoice.findMany({
      where: {
        OR: [{ salesOrderId: { in: orderIds } }, { client: e2eClient }],
      },
      select: { id: true },
    }),
  );
  const productionOrderIds = ids(
    await tx.productionOrder.findMany({
      where: { salesOrderId: { in: orderIds } },
      select: { id: true },
    }),
  );

  await tx.invoicePayment.deleteMany({
    where: { invoiceId: { in: invoiceIds } },
  });
  await tx.invoiceItem.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
  await tx.invoiceDocument.deleteMany({
    where: { invoiceId: { in: invoiceIds } },
  });
  const invoices = await tx.invoice.deleteMany({
    where: { id: { in: invoiceIds } },
  });
  const deliveries = await tx.delivery.deleteMany({
    where: { salesOrderId: { in: orderIds } },
  });
  await tx.productionStep.deleteMany({
    where: { productionOrderId: { in: productionOrderIds } },
  });
  const productionOrders = await tx.productionOrder.deleteMany({
    where: { id: { in: productionOrderIds } },
  });
  await tx.batDocument.deleteMany({
    where: { salesOrderId: { in: orderIds } },
  });
  await tx.salesOrderItem.deleteMany({
    where: { salesOrderId: { in: orderIds } },
  });
  const orders = await tx.salesOrder.deleteMany({
    where: { id: { in: orderIds } },
  });
  await tx.clientVariantPrice.deleteMany({ where: { client: e2eClient } });
  const clients = await tx.client.deleteMany({ where: e2eClient });

  return {
    invoices: invoices.count,
    deliveries: deliveries.count,
    productionOrders: productionOrders.count,
    orders: orders.count,
    clients: clients.count,
  };
}

async function cleanCatalogue(tx: Tx) {
  const productIds = ids(
    await tx.product.findMany({
      where: { name: { startsWith: E2E_PREFIX.PRODUCT } },
      select: { id: true },
    }),
  );
  const sheetIds = ids(
    await tx.productTechnicalSheet.findMany({
      where: { productId: { in: productIds } },
      select: { id: true },
    }),
  );

  await tx.productTechnicalSheetElement.deleteMany({
    where: { technicalSheetId: { in: sheetIds } },
  });
  await tx.productTechnicalSheet.deleteMany({
    where: { id: { in: sheetIds } },
  });
  await tx.productImage.deleteMany({
    where: { productId: { in: productIds } },
  });
  await tx.catalogShareProduct.deleteMany({
    where: { productId: { in: productIds } },
  });
  await tx.bomItem.deleteMany({ where: { productId: { in: productIds } } });
  await tx.productVariant.deleteMany({
    where: { productId: { in: productIds } },
  });
  const products = await tx.product.deleteMany({
    where: { id: { in: productIds } },
  });
  const categories = await tx.category.deleteMany({
    where: {
      name: { startsWith: E2E_PREFIX.CATEGORY },
      products: { none: {} },
    },
  });

  return { products: products.count, categories: categories.count };
}

async function main() {
  const summary = await prisma.$transaction(
    async (tx) => ({
      ...(await cleanSales(tx)),
      ...(await cleanCatalogue(tx)),
    }),
    { timeout: TRANSACTION_TIMEOUT_MS },
  );
  console.log('E2E data removed:', summary);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
