import { PrismaPg } from '@prisma/adapter-pg';

// Each role has its own pool. With the viewer at 3 and six other clients
// at 1 each, the Admin API opens at most 9 PostgreSQL connections per process.
export function createPostgresAdapter(url: string | undefined, max = 1): PrismaPg {
  if (!url) throw new Error('Database connection URL is not configured');
  return new PrismaPg({
    connectionString: url,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
  });
}
