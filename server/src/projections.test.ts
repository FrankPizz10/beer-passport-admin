import * as projectionsModule from './projections';

const collectKeys = (value: any, acc: Set<string>) => {
  if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) { acc.add(k); collectKeys(value[k], acc); }
  }
};

describe('projections', () => {
  it('no projection contains forbidden fields', () => {
    for (const [name, proj] of Object.entries((projectionsModule as any).projections)) {
      const keys = new Set<string>(); collectKeys(proj, keys);
      expect(keys.has('notification_token')).toBe(false);
      expect(keys.has('search_vector')).toBe(false);
      if (name.startsWith('api_keys')) expect(keys.has('key')).toBe(false);
    }
  });
  it('basic user projections exclude sensitive identity and activity', () => {
    for (const select of [projectionsModule.userListSelect, projectionsModule.userDetailSelect]) {
      const keys = new Set<string>(); collectKeys(select, keys);
      for (const field of ['uid', 'email', 'age', '_count', 'user_beers', 'user_badges', 'notifications', 'notification_token']) {
        expect(keys.has(field)).toBe(false);
      }
    }
  });
  it('api_keys projection lacks key', () => {
    const keys = new Set<string>(); collectKeys((projectionsModule as any).apiKeyListSelect, keys);
    expect(keys.has('key')).toBe(false);
  });
  it('owner detail projection includes uid', () => {
    const keys = new Set<string>(); collectKeys(projectionsModule.ownerUserDetailSelect, keys);
    expect(keys.has('uid')).toBe(true);
  });
});
