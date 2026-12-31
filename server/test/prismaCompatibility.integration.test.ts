import { NotificationType, PrismaClient } from '@prisma/client';
import { createPostgresAdapter } from '../src/prismaAdapter';
import { getPrisma } from '../src/db';
import { getWritePrisma } from '../src/writeDb';

const run = process.env.RUN_PRISMA_COMPAT_DB_TESTS === '1' ? describe : describe.skip;

run('Prisma compatibility on disposable PostgreSQL', () => {
  let owner: PrismaClient;

  beforeAll(() => {
    const url = process.env.PRISMA_COMPAT_TEST_URL;
    if (!url || new URL(url).hostname !== '127.0.0.1') {
      throw new Error('Disposable loopback PostgreSQL URL required');
    }
    owner = new PrismaClient({ adapter: createPostgresAdapter(url) });
  });
  afterAll(async () => {
    await Promise.all([owner?.$disconnect(), getPrisma().$disconnect(), getWritePrisma()?.$disconnect()]);
  });

  it('decodes the Server follow-request enum from PostgreSQL', async () => {
    const user = await owner.users.create({ data: {
      uid: 'compat-user', age: 30, email: 'compat@example.com', user_name: 'compat',
    } });
    await owner.$executeRaw`INSERT INTO notifications (user_id, type, message)
      VALUES (${user.id}, 'FOLLOW_REQUEST'::"NotificationType", 'compat')`;
    const notification = await owner.notifications.findFirstOrThrow({ where: { user_id: user.id } });
    expect(notification.type).toBe(NotificationType.FOLLOW_REQUEST);
  });

  it('uses separate viewer and approver roles for scoped image decisions', async () => {
    const beer = await owner.beers.create({ data: { name: 'compat beer' } });
    const image = await owner.beverage_images.create({ data: { beverage_id: beer.id } });
    const viewer = getPrisma();
    const writer = getWritePrisma();
    if (!writer) throw new Error('Disposable approver URL required');
    await expect(viewer.beverage_images.findUnique({ where: { id: image.id }, select: { id: true } }))
      .resolves.toEqual({ id: image.id });
    await expect(viewer.beverage_images.updateMany({ where: { id: image.id }, data: { status: 'approved' } }))
      .rejects.toThrow();
    await writer.$transaction(async tx => {
      const result = await tx.beverage_images.updateMany({
        where: { id: image.id, status: 'pending' }, data: { status: 'approved' },
      });
      expect(result.count).toBe(1);
      await tx.image_review_events.create({ data: {
        beverage_image_id: image.id, beverage_id: beer.id, action: 'approve',
        from_status: 'pending', to_status: 'approved',
      } });
    });
    await expect(writer.beverage_images.updateMany({ where: { id: image.id }, data: { storage_key: 'forbidden' } }))
      .rejects.toThrow();
  });

  it('fails closed on a missing column while an explicit compatible projection still works', async () => {
    await owner.$executeRawUnsafe('ALTER TABLE user_badges RENAME COLUMN earned_at TO compat_earned_at');
    try {
      await expect(owner.user_badges.findMany()).rejects.toThrow();
      await expect(owner.user_badges.findMany({ select: { id: true } })).resolves.toEqual([]);
    } finally {
      await owner.$executeRawUnsafe('ALTER TABLE user_badges RENAME COLUMN compat_earned_at TO earned_at');
    }
  });
});
