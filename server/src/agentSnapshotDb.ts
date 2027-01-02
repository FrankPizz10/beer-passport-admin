import { createObservedPrismaClient } from './observability';
import { PrismaClient } from '@prisma/client';

let reader: PrismaClient | undefined;
export const getAgentSnapshotPrisma = () => {
  const url = process.env.DATABASE_URL_AGENT_READ;
  if (!url) return null;
  if (!reader) reader = createObservedPrismaClient('agent-reader', { datasources: { db: { url } } });
  return reader;
};
