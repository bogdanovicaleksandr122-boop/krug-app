// Ограничение частоты запросов от одного аккаунта Telegram (раньше счётчики жили
// в памяти сервера, теперь — в таблице RateLimit).
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { RateLimit } from '../schema.js';
import { HttpError } from './util.js';

export const LIMITS = {
  createSpecialist: { windowMs: 60 * 60 * 1000, max: 10, message: 'Слишком много заявок подряд, попробуйте позже' },
  payment: { windowMs: 60 * 1000, max: 10, message: 'Слишком много запросов на оплату, попробуйте позже' },
  support: { windowMs: 60 * 60 * 1000, max: 5, message: 'Слишком много обращений подряд, попробуйте позже' },
  share: { windowMs: 60 * 1000, max: 20, message: 'Слишком много запросов, попробуйте позже' },
  track: { windowMs: 60 * 1000, max: 60, message: 'Слишком много запросов, попробуйте позже' },
  photo: { windowMs: 60 * 60 * 1000, max: 30, message: 'Слишком много загрузок фото, попробуйте позже' },
};

export async function checkLimit(name, userId) {
  const limit = LIMITS[name];
  const key = `${name}:${userId}`;
  const now = Date.now();
  const windowStart = now - (now % limit.windowMs);
  // Новое окно — счётчик с единицы, то же окно — +1. Одним запросом.
  const [row] = await db.insert(RateLimit).values({ key, windowStart, hits: 1 })
    .onConflictDoUpdate({
      target: RateLimit.key,
      set: {
        hits: sql`CASE WHEN ${RateLimit.windowStart} = ${windowStart} THEN ${RateLimit.hits} + 1 ELSE 1 END`,
        windowStart,
      },
    })
    .returning();
  if (row && row.hits > limit.max) throw new HttpError(429, limit.message);
}

export async function cleanupRateLimits() {
  await db.delete(RateLimit).where(sql`${RateLimit.windowStart} < ${Date.now() - 24 * 60 * 60 * 1000}`).run();
}
