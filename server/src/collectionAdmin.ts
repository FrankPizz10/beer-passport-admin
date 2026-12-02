import { Prisma, PrismaClient } from '@prisma/client';
import { conflict, invalidParameter, notFound } from './errors';

export type CollectionInput = {
  name: string;
  description: string;
  difficulty: number;
};

type CollectionSnapshot = {
  id: number;
  name: string;
  description: string;
  difficulty: number;
  retired_at: string | null;
  beer_ids?: number[];
};

const toSnapshot = (row: any, beerIds?: number[]): CollectionSnapshot => ({
  id: row.id,
  name: row.name,
  description: row.description,
  difficulty: row.difficulty,
  retired_at: row.retired_at ? new Date(row.retired_at).toISOString() : null,
  ...(beerIds ? { beer_ids: beerIds } : {}),
});

const appendHistory = async (
  tx: Prisma.TransactionClient,
  collectionId: number,
  action: string,
  actorUid: string,
  before: Prisma.InputJsonValue,
  after: Prisma.InputJsonValue,
) => tx.collection_history_events.create({
  data: {
    collection_id: collectionId,
    action,
    actor_uid: actorUid,
    before_data: before,
    after_data: after,
  },
});

const lockActiveCollection = async (tx: Prisma.TransactionClient, id: number) => {
  await tx.$queryRaw`SELECT id FROM collections WHERE id = ${id} FOR UPDATE`;
  const collection = await tx.collections.findUnique({ where: { id } });
  if (!collection) throw notFound('Collection not found.');
  if (collection.retired_at) throw conflict('Retired collections cannot be changed.');
  return collection;
};

export function parseCollectionInput(raw: unknown): CollectionInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw invalidParameter('Collection fields are required.');
  }
  const value = raw as Record<string, unknown>;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const description = typeof value.description === 'string' ? value.description.trim() : '';
  const difficulty = value.difficulty;
  if (!name || name.length > 255) throw invalidParameter('Name must contain 1–255 characters.');
  if (!description || description.length > 255) throw invalidParameter('Description must contain 1–255 characters.');
  if (typeof difficulty !== 'number' || !Number.isSafeInteger(difficulty) || difficulty < 1) {
    throw invalidParameter('Difficulty must be a positive whole number.');
  }
  const extra = Object.keys(value).filter(key => !['name', 'description', 'difficulty'].includes(key));
  if (extra.length) throw invalidParameter(`Unsupported collection field: ${extra[0]}.`);
  return { name, description, difficulty };
}

export async function createCollectionWithHistory(
  prisma: PrismaClient,
  input: CollectionInput,
  actorUid: string,
) {
  return prisma.$transaction(async tx => {
    const created = await tx.collections.create({ data: input });
    await appendHistory(tx, created.id, 'created', actorUid, {}, toSnapshot(created));
    return created;
  });
}

export async function updateCollectionWithHistory(
  prisma: PrismaClient,
  id: number,
  input: CollectionInput,
  actorUid: string,
) {
  return prisma.$transaction(async tx => {
    const before = await lockActiveCollection(tx, id);
    const after = await tx.collections.update({
      where: { id },
      data: { ...input, updated_at: new Date() },
    });
    await appendHistory(tx, id, 'updated', actorUid, toSnapshot(before), toSnapshot(after));
    return after;
  });
}

export async function addBeerToCollectionWithHistory(
  prisma: PrismaClient,
  collectionId: number,
  beerId: number,
  actorUid: string,
) {
  return prisma.$transaction(async tx => {
    await lockActiveCollection(tx, collectionId);
    const beer = await tx.beers.findFirst({ where: { id: beerId, archived_at: null }, select: { id: true } });
    if (!beer) throw notFound('Active beer not found.');
    const membership = await tx.collection_beers.create({
      data: { collection_id: collectionId, beer_id: beerId },
    });
    await tx.collections.update({ where: { id: collectionId }, data: { updated_at: new Date() } });
    await appendHistory(
      tx,
      collectionId,
      'member_added',
      actorUid,
      { beer_id: beerId, included: false },
      { beer_id: beerId, included: true },
    );
    return membership;
  });
}

export async function removeBeerFromCollectionWithHistory(
  prisma: PrismaClient,
  collectionId: number,
  beerId: number,
  actorUid: string,
) {
  return prisma.$transaction(async tx => {
    await lockActiveCollection(tx, collectionId);
    const where = { collection_id_beer_id: { collection_id: collectionId, beer_id: beerId } };
    const membership = await tx.collection_beers.findUnique({ where });
    if (!membership) throw notFound('Collection membership not found.');
    const before = { beer_id: beerId, included: true };
    const removed = await tx.collection_beers.delete({ where });
    await tx.collections.update({ where: { id: collectionId }, data: { updated_at: new Date() } });
    await appendHistory(
      tx,
      collectionId,
      'member_removed',
      actorUid,
      before,
      { beer_id: beerId, included: false },
    );
    // This path deliberately never modifies user_badges; completed progress
    // belongs to the member and remains durable after catalog changes.
    return removed;
  });
}

export async function retireCollectionWithHistory(
  prisma: PrismaClient,
  id: number,
  actorUid: string,
) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM collections WHERE id = ${id} FOR UPDATE`;
    const before = await tx.collections.findUnique({ where: { id } });
    if (!before) throw notFound('Collection not found.');
    if (before.retired_at) return before;
    const members = await tx.collection_beers.findMany({
      where: { collection_id: id },
      select: { beer_id: true },
      orderBy: { beer_id: 'asc' },
    });
    const beerIds = members.map(member => member.beer_id);
    const after = await tx.collections.update({
      where: { id },
      data: { retired_at: new Date(), updated_at: new Date() },
    });
    await appendHistory(
      tx,
      id,
      'retired',
      actorUid,
      toSnapshot(before, beerIds),
      toSnapshot(after, beerIds),
    );
    return after;
  });
}
