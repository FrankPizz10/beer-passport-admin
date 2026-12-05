import { PrismaClient } from '@prisma/client';
import { createObservedPrismaClient } from './observability';

let client: PrismaClient | undefined;
export function getCatalogWritePrisma(): PrismaClient | null {
  const url = process.env.DATABASE_URL_CATALOG_WRITE;
  if (!url) return null;
  if (!client) client = createObservedPrismaClient('catalog-writer', { datasources: { db: { url } } });
  return client;
}
