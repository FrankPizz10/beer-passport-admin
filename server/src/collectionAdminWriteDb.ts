import { PrismaClient } from '@prisma/client';
import { createObservedPrismaClient } from './observability';

let client: PrismaClient | undefined;

// This client uses a dedicated role that can change collections and their
// memberships, but cannot delete collections or alter earned badges/history.
export function getCollectionAdminWritePrisma(): PrismaClient | null {
  const url = process.env.DATABASE_URL_COLLECTION_ADMIN_WRITE;
  if (!url) return null;
  if (!client) client = createObservedPrismaClient('collection-admin-writer', { datasources: { db: { url } } });
  return client;
}
