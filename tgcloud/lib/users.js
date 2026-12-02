// Записи о пользователях Telegram — для статистики в админке.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { TelegramUser } from '../schema.js';

// Создаёт или обновляет запись; возвращает true, если пользователь новый.
export async function touchUser(user) {
  if (!user || !user.id) return false;
  const now = new Date();
  const profile = {
    username: user.username || null,
    firstName: user.first_name || null,
    lastName: user.last_name || null,
    languageCode: user.language_code || null,
  };
  try {
    const created = await db.insert(TelegramUser)
      .values({ id: String(user.id), ...profile, firstSeenAt: now, lastSeenAt: now })
      .onConflictDoNothing({ target: TelegramUser.id })
      .returning({ id: TelegramUser.id });
    if (created.length) return true;
    await db.update(TelegramUser).set({ ...profile, lastSeenAt: now }).where(eq(TelegramUser.id, String(user.id))).run();
  } catch (e) {
    // Статистика не должна мешать основному действию
    console.error('Не удалось обновить пользователя', e);
  }
  return false;
}
