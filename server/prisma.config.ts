import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// The API uses separate runtime connection URLs. CLI database operations
// receive an explicit DATABASE_URL in disposable environments.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  ...(process.env.DATABASE_URL ? { datasource: { url: process.env.DATABASE_URL } } : {}),
});
