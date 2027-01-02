// Lazy Prisma singleton, modeled on the pilot Discovery db module.
// Reads DATABASE_URL through the PostgreSQL adapter.
// Never instantiated at import time by route modules that receive an injected
// client in tests; getPrisma is only called on the default wiring path.
import { PrismaClient } from '@prisma/client';
import { createObservedPrismaClient } from './observability';

let prisma: PrismaClient | undefined;

export const getPrisma = (): PrismaClient => {
  if (!prisma) {
    prisma = createObservedPrismaClient('viewer', process.env.DATABASE_URL);
  }
  return prisma;
};

export type DbClient = any;
