// Таблица AppSetting: простое хранилище «ключ → значение».
import { db } from 'sdk';
import { eq, inArray, sql } from 'sdk/db';
import { AppSetting } from '../schema.js';

export async function getSetting(key) {
  const row = await db.select().from(AppSetting).where(eq(AppSetting.key, key)).get();
  return row ? row.value : null;
}
export async function getSettings(keys) {
  const rows = keys.length ? await db.select().from(AppSetting).where(inArray(AppSetting.key, keys)).all() : [];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
export async function setSetting(key, value) {
  await db.insert(AppSetting).values({ key, value: String(value) })
    .onConflictDoUpdate({ target: AppSetting.key, set: { value: String(value) } }).run();
}

// «Занять» задачу: возвращает true, если с прошлого запуска прошло не меньше
// everyMs, и сразу отмечает новый запуск. Одним условным UPDATE — поэтому два
// одновременных вызова не запустят одну задачу дважды.
export async function claimTask(name, everyMs, now = Date.now()) {
  const key = `task:${name}`;
  await db.insert(AppSetting).values({ key, value: '0' }).onConflictDoNothing({ target: AppSetting.key }).run();
  const res = await db.update(AppSetting)
    .set({ value: String(now) })
    .where(sql`${AppSetting.key} = ${key} AND CAST(${AppSetting.value} AS INTEGER) <= ${now - everyMs}`)
    .run();
  return res.rowsAffected > 0;
}
