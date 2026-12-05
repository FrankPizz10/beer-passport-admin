import { PrismaClient } from '@prisma/client';
import { createObservedPrismaClient } from './observability';

// A separate, narrowly granted connection; unset disables grant/revoke writes.
let client: PrismaClient | undefined;
export function getAdminAccessWritePrisma(): PrismaClient | null {
  const url = process.env.DATABASE_URL_ADMIN_ACCESS_WRITE;
  if (!url) return null;
  if (!client) client = createObservedPrismaClient('admin-access-writer', { datasources: { db: { url } } });
  return client;
}
