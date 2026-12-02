// Резервная копия всей базы и восстановление из неё.
// - Копия: все таблицы → один JSON-файл → бот отправляет его в служебный чат.
//   Формат тот же, что был на Railway (krug-backup, version 1), поэтому старые
//   копии с Railway загружаются в новую базу.
// - Восстановление: админка читает файл на телефоне/компьютере и присылает
//   таблицы порциями (restoreChunk). Только в пустую базу — чтобы случайно не
//   перемешать две разные базы.
import { db, api, InputFile } from 'sdk';
import * as schema from '../schema.js';
import { BACKUP_CHAT_ID } from './config.js';
import { getSettings, setSetting } from './settings.js';
import { HttpError, utf8Bytes } from './util.js';

export const BACKUP_FORMAT_VERSION = 1;
const LAST_BACKUP_KEY = 'backup_last_at';
const LAST_ERROR_KEY = 'backup_last_error';
const TELEGRAM_FILE_LIMIT = 49 * 1024 * 1024;

// Таблицы в порядке восстановления (сначала те, на которые ссылаются другие).
// columns — какие поля берём из файла; dates — какие из них даты.
const TS = ['createdAt'];
export const TABLES = {
  Category: { columns: ['id', 'label', 'icon', 'sortOrder'], upsert: true },
  Subcategory: { columns: ['id', 'categoryId', 'label', 'sortOrder'], upsert: true },
  City: { columns: ['id', 'label', 'country', 'sortOrder', 'isDefault'], upsert: true },
  Specialist: {
    columns: ['id', 'telegramUserId', 'name', 'role', 'about', 'services', 'contactsTelegram', 'contactsInstagram',
      'contactsPhone', 'contactsWebsite', 'locationAddress', 'cityId', 'categoryId', 'subcategoryId', 'status',
      'rejectionReason', 'editRejectionReason', 'editRejectedAt', 'verified', 'pro', 'proExpiresAt', 'boosted',
      'boostedUntil', 'photoFileId', 'pendingChanges', 'worksOnline', 'extraSubcategories', 'proRecurring',
      'proReminderFor', 'boostReminderFor', 'trialBoostUsedAt', 'createdAt', 'updatedAt'],
    dates: ['editRejectedAt', 'proExpiresAt', 'boostedUntil', 'proReminderFor', 'boostReminderFor', 'trialBoostUsedAt', 'createdAt', 'updatedAt'],
  },
  ReferralLink: { columns: ['id', 'code', 'name', 'channel', 'cost', 'currency', 'note', 'targetSpecialistId', 'archived', 'createdAt'], dates: TS },
  TelegramUser: {
    columns: ['id', 'username', 'firstName', 'lastName', 'languageCode', 'lastIp', 'firstSeenAt', 'lastSeenAt', 'firstSource', 'referralLinkId'],
    dates: ['firstSeenAt', 'lastSeenAt'],
  },
  Favorite: { columns: ['telegramUserId', 'specialistId', 'createdAt'], dates: TS },
  Recommendation: { columns: ['telegramUserId', 'specialistId', 'createdAt'], dates: TS },
  Payment: {
    columns: ['id', 'specialistId', 'specialistName', 'telegramUserId', 'type', 'starsAmount', 'durationDays',
      'telegramPaymentChargeId', 'isSubscription', 'isRenewal', 'applied', 'createdAt'],
    dates: TS,
  },
  ModerationLog: { columns: ['id', 'specialistId', 'adminId', 'adminTelegramId', 'action', 'reason', 'createdAt'], dates: TS },
  AppSetting: { columns: ['key', 'value'], upsert: true },
  SupportMessage: { columns: ['id', 'relayChatId', 'relayMessageId', 'telegramUserId', 'createdAt'], dates: TS },
  AppOpen: {
    columns: ['id', 'telegramUserId', 'source', 'referralLinkId', 'specialistId', 'isNewUser', 'platform', 'authDate', 'createdAt'],
    dates: TS,
  },
  SpecialistEvent: { columns: ['id', 'specialistId', 'telegramUserId', 'type', 'detail', 'source', 'createdAt'], dates: TS },
  SearchLog: {
    columns: ['id', 'telegramUserId', 'kind', 'query', 'subcategoryId', 'cityId', 'resultsCount', 'createdAt'],
    dates: TS,
  },
};
// По какому полю строка уникальна (для «уже есть — пропустить / обновить»)
const KEY_COLUMNS = {
  Favorite: ['telegramUserId', 'specialistId'],
  Recommendation: ['telegramUserId', 'specialistId'],
  AppSetting: ['key'],
};
const keyColumns = (name) => KEY_COLUMNS[name] || ['id'];

function pick(row, columns) {
  const out = {};
  for (const c of columns) if (c in row) out[c] = row[c];
  return out;
}

export async function createBackupData() {
  const tables = {};
  for (const [name, info] of Object.entries(TABLES)) {
    const rows = await db.select().from(schema[name]).all();
    tables[name] = rows.map((r) => pick(r, info.columns));
  }
  return { format: 'krug-backup', version: BACKUP_FORMAT_VERSION, createdAt: new Date().toISOString(), tables };
}

function formatSize(bytes) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export async function backupStatus() {
  const s = await getSettings([LAST_BACKUP_KEY, LAST_ERROR_KEY]);
  return { lastBackupAt: s[LAST_BACKUP_KEY] || null, lastError: s[LAST_ERROR_KEY] || null, chatConfigured: !!BACKUP_CHAT_ID };
}

// Делает копию и отправляет её в Telegram. Возвращает краткую сводку.
export async function sendBackupToTelegram(reason = 'автоматический') {
  try {
    if (!BACKUP_CHAT_ID) throw new Error('не задан чат для бэкапов (BACKUP_CHAT_ID или TELEGRAM_FILE_RELAY_CHAT_ID)');
    const data = await createBackupData();
    const bytes = utf8Bytes(JSON.stringify(data));
    if (bytes.length > TELEGRAM_FILE_LIMIT) throw new Error(`файл бэкапа ${formatSize(bytes.length)} — больше лимита Telegram 50 МБ`);
    const fileName = `krug-backup-${data.createdAt.slice(0, 10)}.json`;
    const counts = { specialists: data.tables.Specialist.length, users: data.tables.TelegramUser.length };
    await api.sendDocument({
      chat_id: BACKUP_CHAT_ID,
      document: new InputFile(bytes, fileName, { type: 'application/json' }),
      caption: [
        `💾 Бэкап базы КРУГ (${reason})`,
        `Анкет: ${counts.specialists}, пользователей: ${counts.users}, размер: ${formatSize(bytes.length)}`,
        '',
        'Храните эти файлы и никому не пересылайте: внутри личные данные пользователей.',
      ].join('\n'),
      disable_notification: true,
    });
    await setSetting(LAST_BACKUP_KEY, data.createdAt);
    await setSetting(LAST_ERROR_KEY, '');
    return { ok: true, fileName, size: bytes.length, ...counts };
  } catch (e) {
    const message = e && (e.description || e.message) ? (e.description || e.message) : String(e);
    await setSetting(LAST_ERROR_KEY, `${new Date().toISOString()} ${message}`.slice(0, 500)).catch(() => {});
    throw new HttpError(502, 'Не удалось сделать бэкап: ' + message);
  }
}

/* ---------- восстановление ---------- */

// Можно ли восстанавливать: в базе ещё нет ни анкет, ни пользователей
export async function restoreCheck() {
  const [specialists, users] = await Promise.all([db.$count(schema.Specialist), db.$count(schema.TelegramUser)]);
  return { empty: specialists === 0 && users === 0, specialists, users };
}

function convertRow(info, row) {
  const out = pick(row || {}, info.columns);
  for (const d of info.dates || []) {
    if (out[d] !== undefined && out[d] !== null) {
      const date = new Date(out[d]);
      if (Number.isNaN(date.getTime())) throw new HttpError(400, `Неверная дата в поле ${d}`);
      out[d] = date;
    }
  }
  return out;
}

const RESTORE_KEY = 'restore_started_at';
const RESTORE_WINDOW_MS = 6 * 60 * 60 * 1000;

// Начало восстановления: только в пустую базу. Дальше 6 часов можно присылать порции.
export async function restoreStart() {
  const check = await restoreCheck();
  if (!check.empty) throw new HttpError(409, 'В базе уже есть анкеты или пользователи — восстановление возможно только в пустую базу');
  await setSetting(RESTORE_KEY, String(Date.now()));
  return { ok: true };
}
export async function restoreFinish() {
  await setSetting(RESTORE_KEY, '0');
  return { ok: true };
}

// Порция строк одной таблицы. Повтор той же порции безопасен (уже вставленные
// строки пропускаются), поэтому при обрыве связи порцию можно отправить снова.
export async function restoreChunk(tableName, rows) {
  const started = Number((await getSettings([RESTORE_KEY]))[RESTORE_KEY]) || 0;
  if (Date.now() - started > RESTORE_WINDOW_MS) {
    throw new HttpError(409, 'Восстановление не начато или прервано — начните заново (только в пустую базу)');
  }
  const info = TABLES[tableName];
  if (!info) return { skipped: true }; // таблицы старой базы, которых больше нет (Admin)
  if (!Array.isArray(rows) || rows.length > 500) throw new HttpError(400, 'Порция: до 500 строк');
  const table = schema[tableName];
  const converted = rows.map((r) => convertRow(info, r));
  // Лимит переменных в одном запросе SQLite — вставляем небольшими пачками
  const perInsert = Math.max(1, Math.floor(900 / info.columns.length));
  let inserted = 0;
  for (let i = 0; i < converted.length; i += perInsert) {
    const part = converted.slice(i, i + perInsert);
    if (info.upsert) {
      for (const row of part) {
        const [keyName] = keyColumns(tableName);
        const { [keyName]: _, ...rest } = row;
        await db.insert(table).values(row).onConflictDoUpdate({ target: table[keyName], set: rest }).run();
        inserted += 1;
      }
    } else {
      const target = keyColumns(tableName).map((c) => table[c]);
      const res = await db.insert(table).values(part)
        .onConflictDoNothing({ target: target.length === 1 ? target[0] : target }).returning();
      inserted += res.length;
    }
  }
  return { table: tableName, received: rows.length, inserted };
}

// Сколько строк в каждой таблице — для проверки после восстановления
export async function tableCounts() {
  const out = {};
  for (const name of Object.keys(TABLES)) out[name] = await db.$count(schema[name]);
  return out;
}
