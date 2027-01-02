import { getWritePrisma } from './writeDb';
import { getDiscoveryWritePrisma } from './discoveryWriteDb';
import { getCatalogWritePrisma } from './catalogWriteDb';
import { getCollectionAdminWritePrisma } from './collectionAdminWriteDb';
import { getAdminAccessWritePrisma } from './adminAccessDb';
import { getAgentSnapshotPrisma } from './agentSnapshotDb';
import { createPostgresAdapter } from './prismaAdapter';

describe('optional database connections', () => {
  it('keeps each scoped client disabled without its own URL', () => {
    const keys = [
      'DATABASE_URL_WRITE', 'DATABASE_URL_DISCOVERY_WRITE', 'DATABASE_URL_CATALOG_WRITE',
      'DATABASE_URL_COLLECTION_ADMIN_WRITE', 'DATABASE_URL_ADMIN_ACCESS_WRITE', 'DATABASE_URL_AGENT_READ',
    ];
    const original = keys.map(key => process.env[key]);
    try {
      keys.forEach(key => { delete process.env[key]; });
      expect(getWritePrisma()).toBeNull();
      expect(getDiscoveryWritePrisma()).toBeNull();
      expect(getCatalogWritePrisma()).toBeNull();
      expect(getCollectionAdminWritePrisma()).toBeNull();
      expect(getAdminAccessWritePrisma()).toBeNull();
      expect(getAgentSnapshotPrisma()).toBeNull();
      expect(() => createPostgresAdapter(undefined)).toThrow('Database connection URL is not configured');
    } finally {
      keys.forEach((key, index) => {
        if (original[index] === undefined) delete process.env[key];
        else process.env[key] = original[index];
      });
    }
  });
});
