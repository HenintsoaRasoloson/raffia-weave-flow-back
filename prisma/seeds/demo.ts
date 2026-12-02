import type { PrismaClient } from '../../src/generated/prisma/client';
import {
  DEMO_CLIENTS,
  DEMO_COMPONENTS,
  DEMO_PRODUCTS,
  DEMO_SUPPLIERS,
} from './demo.data';

export async function seedDemoData(prisma: PrismaClient) {
  const suppliers = new Map<string, string>();
  for (const supplier of DEMO_SUPPLIERS) {
    const row = await prisma.supplier.upsert({
      where: { name: supplier.name },
      create: { ...supplier },
      update: { ...supplier },
    });
    suppliers.set(row.name, row.id);
  }

  const components = new Map<string, string>();
  for (const { supplierName, ...component } of DEMO_COMPONENTS) {
    const supplierId = supplierName ? suppliers.get(supplierName) : null;
    const row = await prisma.component.upsert({
      where: { ref: component.ref },
      create: { ...component, supplierId },
      update: { ...component, supplierId },
    });
    components.set(row.ref, row.id);
  }

  for (const client of DEMO_CLIENTS) {
    const existing = await prisma.client.findFirst({
      where: { name: client.name },
    });
    if (existing) {
      await prisma.client.update({ where: { id: existing.id }, data: client });
    } else {
      await prisma.client.create({ data: client });
    }
  }

  for (const { variants, bom, categoryCode, ...product } of DEMO_PRODUCTS) {
    const category = await prisma.category.findUniqueOrThrow({
      where: { code: categoryCode },
    });
    const row = await prisma.product.upsert({
      where: { ref: product.ref },
      create: { ...product, categoryId: category.id },
      update: { ...product, categoryId: category.id },
    });

    for (const { colorName, ...variant } of variants) {
      const color = await prisma.color.findFirst({
        where: { name: colorName },
      });
      await prisma.productVariant.upsert({
        where: { sku: variant.sku },
        create: { ...variant, productId: row.id, colorId: color?.id },
        update: { ...variant, productId: row.id, colorId: color?.id },
      });
    }

    for (const line of bom) {
      const componentId = components.get(line.componentRef);
      if (!componentId) continue;
      const existing = await prisma.bomItem.findFirst({
        where: {
          productId: row.id,
          componentId,
          variantId: null,
          colorId: null,
        },
      });
      if (existing) {
        await prisma.bomItem.update({
          where: { id: existing.id },
          data: { quantity: line.quantity },
        });
      } else {
        await prisma.bomItem.create({
          data: { productId: row.id, componentId, quantity: line.quantity },
        });
      }
    }
  }
}
