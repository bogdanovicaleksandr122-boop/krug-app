// Фоновые задачи. На платформе нет планировщика (расписания), поэтому задачи
// запускаются «попутно»: когда кто-то открывает приложение, пишет боту или
// админ нажимает «Запустить сейчас». За один раз выполняется не больше одной
// задачи, чтобы никого не задерживать. Если в приложение долго никто не заходит,
// задачи просто подождут до следующего захода.
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { AppOpen, SpecialistEvent, SearchLog } from '../schema.js';
import { claimTask, setSetting } from './settings.js';
import { expireStatuses, runNotifications } from './notifications.js';
import { sendBackupToTelegram } from './backup.js';
import { cleanupRateLimits } from './rateLimit.js';
import { BACKUP_CHAT_ID } from './config.js';

const HOUR = 60 * 60 * 1000;
// Подробную статистику храним 13 месяцев — хватает для сравнения год к году
const STATS_KEEP_DAYS = 400;

async function cleanupOldStats() {
  const before = Date.now() - STATS_KEEP_DAYS * 24 * HOUR;
  await db.delete(AppOpen).where(sql`${AppOpen.createdAt} < ${before}`).run();
  await db.delete(SpecialistEvent).where(sql`${SpecialistEvent.createdAt} < ${before}`).run();
  await db.delete(SearchLog).where(sql`${SearchLog.createdAt} < ${before}`).run();
  await cleanupRateLimits();
}

export const TASKS = [
  { name: 'expire', every: HOUR, run: expireStatuses },
  { name: 'notifications', every: 15 * 60 * 1000, run: runNotifications },
  {
    name: 'backup',
    every: 24 * HOUR,
    when: () => !!BACKUP_CHAT_ID,
    run: async () => {
      try {
        return await sendBackupToTelegram('ежедневный');
      } catch (e) {
        // Не получилось — попробуем снова через час, а не через сутки
        await setSetting('task:backup', String(Date.now() - 23 * HOUR));
        throw e;
      }
    },
  },
  { name: 'cleanup', every: 24 * HOUR, run: cleanupOldStats },
];

export async function runMaintenance() {
  for (const task of TASKS) {
    if (task.when && !task.when()) continue;
    if (!(await claimTask(task.name, task.every))) continue;
    try {
      const result = await task.run();
      return { task: task.name, ok: true, result: result || null };
    } catch (e) {
      console.error(`Фоновая задача ${task.name} не удалась:`, e);
      return { task: task.name, ok: false, error: e && e.message };
    }
  }
  return null;
}

// Вызов, который никогда не ломает основное действие
export async function runMaintenanceSafely() {
  try {
    return await runMaintenance();
  } catch (e) {
    console.error('Фоновые задачи:', e);
    return null;
  }
}
