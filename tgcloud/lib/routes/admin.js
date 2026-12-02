// Админка. Открывается только внутри Telegram (как мини-приложение), а вызовы
// принимаются только от аккаунтов из списка ADMIN_TELEGRAM_IDS — проверка в
// endpoints/admin.js перед каждым вызовом. Пароли и токены больше не нужны.
import { db, api, InputFile } from 'sdk';
import { and, or, eq, ne, desc, asc, inArray, isNotNull, gte, sql, count, sum } from 'sdk/db';
import {
  Category, Subcategory, City, Specialist, ModerationLog, TelegramUser, Favorite, Payment, ReferralLink,
} from '../../schema.js';
import { Router } from '../router.js';
import { BOT_USERNAME, adminIds, appLink } from '../config.js';
import {
  HttpError, badRequest, notFound, parseId, DAY_MS, toPublicId, fromPublicId, slugify, formatDateTime, utf8Bytes,
} from '../util.js';
import {
  loadSpecialist, saveSpecialist, createSpecialist, deleteSpecialist, withRelations, withoutSearch, reindexSpecialists, normalizeText,
} from '../specialists.js';
import { uploadPhoto, readPhoto } from '../photos.js';
import { getPrices, setPrices } from '../prices.js';
import { cancelProSubscription } from '../subscriptions.js';
import { sendMessage } from '../telegram.js';
import { getSetting, setSetting, getSettings } from '../settings.js';
import { parseCsv, csvCell } from '../csv.js';
import { clampDays, specialistStats, appAnalytics, referralSummaries, referralDetails } from '../analytics.js';
import {
  backupStatus, sendBackupToTelegram, restoreCheck, restoreStart, restoreChunk, restoreFinish, tableCounts, TABLES,
} from '../backup.js';
import { runMaintenance, TASKS } from '../maintenance.js';
import { atOrAfter } from '../dates.js';

export const router = new Router();

/* ================= Вход ================= */

// Админка при открытии спрашивает «кто я». О каждом новом входе (новом запуске
// мини-приложения админом) бот пишет всем админам — чужой вход сразу будет виден.
router.get('/session', async (req) => {
  const u = req.user;
  const key = `admin_seen:${u.id}`;
  if (req.authDate && (await getSetting(key)) !== String(req.authDate)) {
    await setSetting(key, String(req.authDate));
    const who = u.username ? `@${u.username}` : [u.first_name, u.last_name].filter(Boolean).join(' ') || `id ${u.id}`;
    const text = [
      '🔐 Вход в админку КРУГ',
      `Кто: ${who} (ID ${u.id})`,
      `Когда: ${formatDateTime(new Date())} (время Болгарии)`,
      '',
      'Если это были не вы — попросите Claude убрать лишний ID из списка админов (ADMIN_TELEGRAM_IDS) и выложить новую версию.',
    ].join('\n');
    for (const id of adminIds()) await sendMessage(id, text);
  }
  return { ok: true, user: { id: u.id, username: u.username || null, firstName: u.first_name || null }, botUsername: BOT_USERNAME };
});

/* ================= Вспомогательное ================= */

// Подмешивает данные о том, кто подал анкету (из TelegramUser), и публичный номер
async function attachSubmitters(specialists) {
  const withRel = await withRelations(specialists);
  const ids = [...new Set(specialists.map((s) => s.telegramUserId).filter(Boolean))];
  const users = ids.length ? await db.select().from(TelegramUser).where(inArray(TelegramUser.id, ids)).all() : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return withRel.map((s) => ({
    ...withoutSearch(s),
    publicId: toPublicId(s.id),
    submitter: s.telegramUserId
      ? (byId.get(s.telegramUserId) || { id: s.telegramUserId, username: null, firstName: null, lastName: null })
      : null,
  }));
}

async function logModeration(specialistId, req, action, reason = null) {
  await db.insert(ModerationLog).values({
    specialistId, adminTelegramId: String(req.user.id), action, reason, createdAt: new Date(),
  }).run();
}

/* ================= Очередь модерации ================= */

// Новые анкеты и правки опубликованных. Анкеты с PRO — первыми.
router.get('/pending', async () => {
  const pending = await db.select().from(Specialist)
    .where(or(eq(Specialist.status, 'pending'), isNotNull(Specialist.pendingChanges)))
    .orderBy(desc(Specialist.pro), asc(Specialist.updatedAt)).all();
  return attachSubmitters(pending);
});

router.post('/specialists/:id/approve', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!specialist) throw notFound('Анкета не найдена');
  // Правка опубликованной анкеты — применяем накопленные изменения; новая — публикуем
  const data = specialist.pendingChanges
    ? { ...specialist.pendingChanges, status: 'published', pendingChanges: null }
    : { status: 'published' };
  const updated = await saveSpecialist(id, data);
  await logModeration(id, req, 'approve');
  if (updated.telegramUserId) {
    await sendMessage(updated.telegramUserId, specialist.pendingChanges && specialist.status === 'published'
      ? `✅ Изменения в анкете «${updated.name}» опубликованы.`
      : `✅ Ваша анкета «${updated.name}» опубликована в КРУГ!`);
  }
  return withoutSearch(updated);
});

router.post('/specialists/:id/reject', async (req) => {
  const id = parseId(req.params.id);
  const reason = req.body.reason ? String(req.body.reason).slice(0, 1000) : null;
  const specialist = await loadSpecialist(id);
  if (!specialist) throw notFound('Анкета не найдена');
  // Отклонение правки — анкета остаётся как была, причину видит владелец в кабинете
  const data = specialist.pendingChanges
    ? { pendingChanges: null, status: 'published', editRejectionReason: reason || 'Без указания причины', editRejectedAt: new Date() }
    : { status: 'rejected', rejectionReason: reason || 'Без указания причины' };
  const updated = await saveSpecialist(id, data);
  await logModeration(id, req, 'reject', reason);
  if (updated.telegramUserId) {
    await sendMessage(updated.telegramUserId, specialist.pendingChanges
      ? `⚠️ Ваши последние изменения в анкете «${updated.name}» отклонены модератором.\nПричина: ${updated.editRejectionReason}`
      : `❌ Ваша анкета «${updated.name}» отклонена.\nПричина: ${updated.rejectionReason}`);
  }
  return withoutSearch(updated);
});

/* ================= Управление анкетами ================= */

// Все анкеты (любой статус) с фильтром по статусу и поиском: имя/специализация,
// номер анкеты (100000000042), Telegram ID или username подавшего
router.get('/specialists', async (req) => {
  const conditions = [];
  if (req.query.status) conditions.push(eq(Specialist.status, String(req.query.status)));
  const term = String(req.query.search || '').trim().slice(0, 100);
  if (term) {
    const or_ = [sql`instr(${Specialist.searchText}, ${normalizeText(term)}) > 0`];
    const idFromPublic = fromPublicId(term);
    if (idFromPublic) or_.push(eq(Specialist.id, idFromPublic));
    const usernameQuery = term.replace(/^@/, '').toLowerCase();
    const users = await db.select({ id: TelegramUser.id }).from(TelegramUser)
      .where(or(eq(TelegramUser.id, term), sql`instr(lower(${TelegramUser.username}), ${usernameQuery}) > 0`)).limit(500).all();
    if (users.length) or_.push(inArray(Specialist.telegramUserId, users.map((u) => u.id)));
    conditions.push(or(...or_));
  }
  const query = db.select().from(Specialist);
  const list = await (conditions.length ? query.where(and(...conditions)) : query).orderBy(desc(Specialist.createdAt)).all();
  return attachSubmitters(list);
});

router.get('/specialists/:id', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!specialist) throw notFound('Анкета не найдена');
  const [withSubmitter] = await attachSubmitters([specialist]);
  return withSubmitter;
});

const TEXT_FIELDS = ['name', 'role', 'about', 'contactsTelegram', 'contactsInstagram', 'contactsPhone', 'contactsWebsite',
  'locationAddress', 'cityId', 'categoryId', 'subcategoryId', 'rejectionReason'];
const FLAG_FIELDS = ['verified', 'pro', 'boosted', 'worksOnline'];
const DATE_FIELDS = ['proExpiresAt', 'boostedUntil'];

function pickEditableFields(body) {
  const data = {};
  for (const key of TEXT_FIELDS) {
    if (key in body) data[key] = body[key] == null || body[key] === '' ? null : String(body[key]).slice(0, 2000);
  }
  for (const key of FLAG_FIELDS) if (key in body) data[key] = body[key] === true;
  for (const key of DATE_FIELDS) {
    if (key in body) {
      const d = body[key] ? new Date(body[key]) : null;
      if (d && Number.isNaN(d.getTime())) throw badRequest('Неверная дата');
      data[key] = d;
    }
  }
  if ('status' in body) {
    if (!['pending', 'published', 'rejected'].includes(body.status)) throw badRequest('Неверный статус');
    data.status = body.status;
  }
  if ('services' in body) {
    data.services = Array.isArray(body.services) ? body.services.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  }
  if ('extraSubcategories' in body) {
    data.extraSubcategories = Array.isArray(body.extraSubcategories) ? body.extraSubcategories.filter((x) => typeof x === 'string') : [];
  }
  if ('telegramUserId' in body) data.telegramUserId = body.telegramUserId;
  if ('about' in data && data.about === null) data.about = '';
  return data;
}

// Новый владелец анкеты: пусто — снять владельца; иначе это должен быть реальный
// пользователь, который хоть раз открывал приложение (защита от опечаток)
async function resolveOwnerId(telegramUserId) {
  if (telegramUserId === undefined) return undefined;
  const trimmed = telegramUserId == null ? '' : String(telegramUserId).trim();
  if (!trimmed) return null;
  const user = await db.select().from(TelegramUser).where(eq(TelegramUser.id, trimmed)).get();
  if (!user) throw badRequest(`Пользователь с Telegram ID «${trimmed}» не найден — он должен хотя бы раз открыть приложение КРУГ`);
  return trimmed;
}

async function checkCatalogRefs(data) {
  if (data.subcategoryId) {
    const sub = await db.select().from(Subcategory).where(eq(Subcategory.id, data.subcategoryId)).get();
    if (!sub) throw badRequest('Такой подкатегории нет');
    if (data.categoryId && sub.categoryId !== data.categoryId) throw badRequest('Подкатегория не из этой категории');
  }
  if (data.cityId) {
    const city = await db.select().from(City).where(eq(City.id, data.cityId)).get();
    if (!city) throw badRequest('Такого города нет');
  }
}

// Ручное создание анкеты админом — можно сразу опубликовать и выставить отметки
router.post('/specialists', async (req) => {
  const data = pickEditableFields(req.body);
  if (!data.name || !data.role || !data.categoryId || !data.subcategoryId) {
    throw badRequest('Не хватает обязательных полей (имя, специализация, категория, подкатегория)');
  }
  await checkCatalogRefs(data);
  data.telegramUserId = await resolveOwnerId(data.telegramUserId);
  if (data.telegramUserId) data.verified = true; // назначили владельца вручную — считаем подтверждённым
  const specialist = await createSpecialist({ status: 'published', services: [], about: '', ...data });
  return withoutSearch(specialist);
});

// Полное ручное редактирование (любые поля, включая отметки, без оплаты)
router.put('/specialists/:id', async (req) => {
  const id = parseId(req.params.id);
  if (!(await loadSpecialist(id))) throw notFound('Анкета не найдена');
  const data = pickEditableFields(req.body);
  if ('name' in data && !data.name) throw badRequest('Имя не может быть пустым');
  await checkCatalogRefs(data);
  data.pendingChanges = null; // правка админом отменяет несогласованные правки владельца
  data.telegramUserId = await resolveOwnerId(data.telegramUserId);
  if (data.telegramUserId === undefined) delete data.telegramUserId;
  if (data.telegramUserId) data.verified = true;
  const specialist = await saveSpecialist(id, data);
  await logModeration(id, req, 'admin-edit');
  return withoutSearch(specialist);
});

router.delete('/specialists/:id', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!specialist) throw notFound('Анкета не найдена');
  if (specialist.proRecurring) await cancelProSubscription(id);
  await deleteSpecialist(id);
  return null;
});

// Фото от админа применяется сразу, без очереди модерации
router.post('/specialists/:id/photo', async (req) => {
  const id = parseId(req.params.id);
  if (!(await loadSpecialist(id))) throw notFound('Анкета не найдена');
  const fileId = await uploadPhoto(req.body.data);
  const updated = await saveSpecialist(id, { photoFileId: fileId });
  return { ok: true, specialist: withoutSearch(updated) };
});

// Текущее фото анкеты (любой статус)
router.get('/specialists/:id/photo', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!specialist || !specialist.photoFileId) throw notFound('Фото не найдено');
  return readPhoto(specialist.photoFileId);
});

// Фото, которое ещё не одобрено: из правки или приложенное к новой анкете
router.get('/specialists/:id/pending-photo', async (req) => {
  const s = await loadSpecialist(parseId(req.params.id));
  const fileId = s && ((s.pendingChanges && s.pendingChanges.photoFileId) || (s.status !== 'published' && s.photoFileId));
  if (!fileId) throw notFound('Нет фото на проверке');
  return readPhoto(fileId);
});

/* ================= Категории и города ================= */

// После переименования категории/подкатегории/города обновляем текст для поиска у всех анкет
async function reindexAll() {
  let afterId = 0;
  for (let i = 0; i < 1000; i += 1) {
    const r = await reindexSpecialists(afterId, 200);
    afterId = r.lastId;
    if (r.done) break;
  }
}

router.put('/categories/:id', async (req) => {
  const { label, icon, sortOrder } = req.body;
  const data = {};
  if (label !== undefined) data.label = String(label).trim().slice(0, 100);
  if (icon !== undefined) data.icon = String(icon).slice(0, 30);
  if (sortOrder !== undefined) data.sortOrder = Number(sortOrder) || 0;
  if (data.label === '') throw badRequest('Название не может быть пустым');
  const [category] = await db.update(Category).set(data).where(eq(Category.id, req.params.id)).returning();
  if (!category) throw badRequest('Не удалось сохранить категорию');
  if ('label' in data) await reindexAll();
  return category;
});

router.put('/subcategories/:id', async (req) => {
  const { label, sortOrder } = req.body;
  const data = {};
  if (label !== undefined) data.label = String(label).trim().slice(0, 100);
  if (sortOrder !== undefined) data.sortOrder = Number(sortOrder) || 0;
  if (data.label === '') throw badRequest('Название не может быть пустым');
  const [subcategory] = await db.update(Subcategory).set(data).where(eq(Subcategory.id, req.params.id)).returning();
  if (!subcategory) throw badRequest('Не удалось сохранить подкатегорию');
  if ('label' in data) await reindexAll();
  return subcategory;
});

async function uniqueCityId(label) {
  const base = slugify(label);
  let id = base;
  for (let n = 2; await db.select().from(City).where(eq(City.id, id)).get(); n += 1) id = `${base}-${n}`;
  return id;
}

router.post('/cities', async (req) => {
  const { label, country, sortOrder, isDefault } = req.body;
  if (!label || !country) throw badRequest('Нужны название города и страна');
  const [city] = await db.insert(City).values({
    id: await uniqueCityId(label),
    label: String(label).trim().slice(0, 100),
    country: String(country).trim().slice(0, 100),
    sortOrder: Number(sortOrder) || 0,
    isDefault: !!isDefault,
  }).returning();
  return city;
});

router.put('/cities/:id', async (req) => {
  const { label, country, sortOrder, isDefault } = req.body;
  const data = {};
  if (label !== undefined) data.label = String(label).trim().slice(0, 100);
  if (country !== undefined) data.country = String(country).trim().slice(0, 100);
  if (sortOrder !== undefined) data.sortOrder = Number(sortOrder) || 0;
  if (isDefault !== undefined) data.isDefault = !!isDefault;
  if (data.label === '' || data.country === '') throw badRequest('Название и страна не могут быть пустыми');
  const [city] = await db.update(City).set(data).where(eq(City.id, req.params.id)).returning();
  if (!city) throw badRequest('Не удалось сохранить город');
  if ('label' in data) await reindexAll();
  return city;
});

/* ================= Массовая загрузка через CSV ================= */

const VALID_ICONS = ['home', 'sparkle', 'gear', 'doc', 'cap', 'cup', 'car', 'box', 'users', 'dumbbell', 'smiley', 'paw', 'building', 'briefcase', 'gift', 'heart'];
const truthy = (v) => ['да', 'yes', 'true', '1', 'y', 'д'].includes(String(v || '').trim().toLowerCase());

// Принимает текст CSV. Если страны/города/категории/подкатегории ещё нет — создаёт.
router.post('/specialists/bulk-csv', async (req) => {
  const text = String(req.body.csv || '');
  if (text.length > 5 * 1024 * 1024) throw badRequest('Файл слишком большой (до 5 МБ)');
  let rows;
  try {
    rows = parseCsv(text);
  } catch (e) {
    throw badRequest('Не удалось прочитать CSV: ' + e.message);
  }
  if (!rows.length) throw badRequest('Файл пустой или без строк с данными');
  // Выгрузка ставит апостроф перед текстом, похожим на формулу Excel, — снимаем его
  rows = rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [
    k, typeof v === 'string' && /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v,
  ])));

  const [existingCities, existingCategories, existingSubcategories] = await Promise.all([
    db.select().from(City).all(), db.select().from(Category).all(), db.select().from(Subcategory).all(),
  ]);
  const low = (s) => normalizeText(s);
  const cityMap = new Map(existingCities.map((c) => [`${low(c.label)}|${low(c.country)}`, c]));
  const categoryMap = new Map(existingCategories.map((c) => [low(c.label), c]));
  const subcategoryMap = new Map(existingSubcategories.map((s) => [`${s.categoryId}|${low(s.label)}`, s]));
  const usedIds = new Set([...existingCities, ...existingCategories, ...existingSubcategories].map((x) => x.id));
  const uniqueId = (base) => {
    let id = slugify(base);
    for (let n = 2; usedIds.has(id); n += 1) id = `${slugify(base)}-${n}`;
    usedIds.add(id);
    return id;
  };

  const createdCities = [];
  const createdCategories = [];
  const createdSubcategories = [];
  const createdIds = [];
  const errors = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const lineNo = i + 2;
    try {
      const countryName = (row.country || '').trim();
      const cityName = (row.city || '').trim();
      const categoryName = (row.category || '').trim();
      const subcategoryName = (row.subcategory || '').trim();
      const name = (row.name || '').trim();
      if (!cityName || !categoryName || !subcategoryName || !name) {
        errors.push(`Строка ${lineNo}: не хватает city/category/subcategory/name`);
        continue;
      }
      const cityKey = `${low(cityName)}|${low(countryName || 'Bulgaria')}`;
      let city = cityMap.get(cityKey);
      if (!city) {
        [city] = await db.insert(City).values({
          id: uniqueId(cityName), label: cityName, country: countryName || 'Bulgaria',
          sortOrder: existingCities.length + createdCities.length, isDefault: false,
        }).returning();
        cityMap.set(cityKey, city);
        createdCities.push(city);
      }
      let category = categoryMap.get(low(categoryName));
      if (!category) {
        const iconRaw = (row.category_icon || '').trim().toLowerCase();
        [category] = await db.insert(Category).values({
          id: uniqueId(categoryName), label: categoryName, icon: VALID_ICONS.includes(iconRaw) ? iconRaw : 'briefcase',
          sortOrder: existingCategories.length + createdCategories.length,
        }).returning();
        categoryMap.set(low(categoryName), category);
        createdCategories.push(category);
      }
      const subKey = `${category.id}|${low(subcategoryName)}`;
      let subcategory = subcategoryMap.get(subKey);
      if (!subcategory) {
        [subcategory] = await db.insert(Subcategory).values({
          id: uniqueId(`${category.id}-${subcategoryName}`), categoryId: category.id, label: subcategoryName, sortOrder: 0,
        }).returning();
        subcategoryMap.set(subKey, subcategory);
        createdSubcategories.push(subcategory);
      }
      const statusRaw = (row.status || 'published').trim().toLowerCase();
      const now = new Date();
      const [specialist] = await db.insert(Specialist).values({
        name: name.slice(0, 100),
        role: ((row.role || '').trim() || subcategory.label).slice(0, 200),
        about: (row.about || '').trim().slice(0, 1500),
        services: (row.services || '').split('|').map((s) => s.trim()).filter(Boolean).slice(0, 20),
        contactsTelegram: (row.contactsTelegram || '').trim() || null,
        contactsInstagram: (row.contactsInstagram || '').trim() || null,
        contactsPhone: (row.contactsPhone || '').trim() || null,
        contactsWebsite: (row.contactsWebsite || '').trim() || null,
        locationAddress: (row.locationAddress || '').trim() || null,
        cityId: city.id,
        categoryId: category.id,
        subcategoryId: subcategory.id,
        status: ['pending', 'published', 'rejected'].includes(statusRaw) ? statusRaw : 'published',
        verified: truthy(row.verified),
        pro: truthy(row.pro),
        boosted: truthy(row.boosted),
        worksOnline: truthy(row.online),
        createdAt: now,
        updatedAt: now,
      }).returning({ id: Specialist.id });
      createdIds.push(specialist.id);
    } catch (e) {
      errors.push(`Строка ${lineNo}: ${e.message}`);
    }
  }
  // Текст для поиска у новых анкет
  if (createdIds.length) {
    let afterId = Math.min(...createdIds) - 1;
    for (let i = 0; i < 1000; i += 1) {
      const r = await reindexSpecialists(afterId, 200);
      afterId = r.lastId;
      if (r.done) break;
    }
  }
  return {
    createdSpecialists: createdIds.length,
    createdCities: createdCities.map((c) => c.label),
    createdCategories: createdCategories.map((c) => c.label),
    createdSubcategories: createdSubcategories.map((s) => s.label),
    errors,
  };
});

/* ================= Сводка, пользователи, цены, рассылка ================= */

router.get('/stats', async () => {
  const now = Date.now();
  const dayAgo = new Date(now - DAY_MS);
  const weekAgo = new Date(now - 7 * DAY_MS);
  const S = Specialist;
  const [
    totalUsers, activeUsers24h, activeUsers7d,
    totalSpecialists, pendingCount, publishedCount, rejectedCount,
    totalCategories, totalCities, totalFavorites, proCount, boostedCount, newSpecialists7d,
    paymentsAgg, categoryCounts, cityCounts,
  ] = await Promise.all([
    db.$count(TelegramUser),
    db.$count(TelegramUser, atOrAfter(TelegramUser.lastSeenAt, dayAgo)),
    db.$count(TelegramUser, atOrAfter(TelegramUser.lastSeenAt, weekAgo)),
    db.$count(S),
    db.$count(S, eq(S.status, 'pending')),
    db.$count(S, eq(S.status, 'published')),
    db.$count(S, eq(S.status, 'rejected')),
    db.$count(Category),
    db.$count(City),
    db.$count(Favorite),
    db.$count(S, eq(S.pro, true)),
    db.$count(S, eq(S.boosted, true)),
    db.$count(S, atOrAfter(S.createdAt, weekAgo)),
    db.select({ type: Payment.type, n: count(), stars: sum(Payment.starsAmount) }).from(Payment).groupBy(Payment.type).all(),
    db.all(sql`SELECT "categoryId" AS id, COUNT(*) AS n FROM "Specialist" GROUP BY 1 ORDER BY n DESC LIMIT 5`),
    db.all(sql`SELECT "cityId" AS id, COUNT(*) AS n FROM "Specialist" GROUP BY 1 ORDER BY n DESC LIMIT 5`),
  ]);
  const [categories, cities] = await Promise.all([db.select().from(Category).all(), db.select().from(City).all()]);
  return {
    users: { total: totalUsers, active24h: activeUsers24h, active7d: activeUsers7d },
    specialists: {
      total: totalSpecialists, pending: pendingCount, published: publishedCount, rejected: rejectedCount,
      pro: proCount, boosted: boostedCount, newLast7d: newSpecialists7d,
    },
    catalog: { categories: totalCategories, cities: totalCities },
    favorites: totalFavorites,
    payments: paymentsAgg.map((p) => ({ type: p.type, count: Number(p.n), starsTotal: Number(p.stars) || 0 })),
    topCategories: categoryCounts.map((c) => ({
      label: (categories.find((x) => x.id === c.id) || {}).label || c.id, count: Number(c.n),
    })),
    topCities: cityCounts.map((c) => ({
      label: (cities.find((x) => x.id === c.id) || {}).label || c.id || 'Без города', count: Number(c.n),
    })),
  };
});

router.get('/users', async () => {
  const [users, links] = await Promise.all([
    db.select().from(TelegramUser).orderBy(desc(TelegramUser.lastSeenAt)).limit(5000).all(),
    db.select({ id: ReferralLink.id, name: ReferralLink.name }).from(ReferralLink).all(),
  ]);
  const linkById = new Map(links.map((l) => [l.id, l]));
  return users.map((u) => ({ ...u, referralLink: u.referralLinkId ? { name: (linkById.get(u.referralLinkId) || {}).name || '' } : null }));
});

router.get('/prices', async () => getPrices());

router.put('/prices', async (req) => {
  const { pro_price, boost_price_7, boost_price_30 } = req.body;
  const values = { pro_price, boost_price_7, boost_price_30 };
  if (!Object.values(values).every((v) => v !== undefined && Number(v) > 0 && Number(v) <= 100000)) {
    throw badRequest('Все три цены обязательны и должны быть больше нуля');
  }
  await setPrices(values);
  return getPrices();
});

// Рассылка всем, кто открывал приложение. Админка отправляет порциями (по 25
// человек за вызов), чтобы один вызов не длился слишком долго.
const BROADCAST_BATCH = 25;
router.post('/broadcast', async (req) => {
  const text = String(req.body.text || '').trim();
  if (!text) throw badRequest('Введите текст рассылки');
  if (text.length > 4000) throw badRequest('Слишком длинный текст (до 4000 символов)');
  const after = String(req.body.after || '');
  const total = after ? null : await db.$count(TelegramUser);
  const users = await db.select({ id: TelegramUser.id }).from(TelegramUser)
    .where(sql`${TelegramUser.id} > ${after}`).orderBy(asc(TelegramUser.id)).limit(BROADCAST_BATCH).all();
  let sent = 0;
  let failed = 0;
  for (const u of users) {
    if (await sendMessage(u.id, text)) sent += 1; else failed += 1;
  }
  return {
    total, sent, failed,
    next: users.length === BROADCAST_BATCH ? users[users.length - 1].id : null,
  };
});

/* ================= Статистика и рекламные ссылки ================= */

router.get('/analytics', async (req) => appAnalytics(clampDays(req.query.days)));

router.get('/specialists/:id/stats', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!specialist) throw notFound('Анкета не найдена');
  return specialistStats(specialist.id, clampDays(req.query.days));
});

// Код ссылки попадает в t.me/бот/app?startapp=r_<код>: латиница, цифры, «_», «-»
const CODE_RE = /^[A-Za-z0-9_-]{2,40}$/;

function cleanText(value, max) {
  if (value === undefined) return undefined;
  const s = value == null ? '' : String(value).trim().slice(0, max);
  return s || null;
}
function cleanCost(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) throw badRequest('Стоимость должна быть числом не меньше нуля');
  return n;
}
// Анкету, на которую ведёт ссылка, админ указывает публичным номером
async function cleanTarget(value) {
  if (value === undefined) return undefined;
  const raw = value == null ? '' : String(value).trim();
  if (!raw) return null;
  const specialist = await loadSpecialist(fromPublicId(raw));
  if (!specialist) throw badRequest(`Анкета № ${raw} не найдена`);
  return specialist.id;
}

async function withLinkInfo(links) {
  const summaries = await referralSummaries();
  const targetIds = links.map((l) => l.targetSpecialistId).filter(Boolean);
  const targets = targetIds.length
    ? await db.select({ id: Specialist.id, name: Specialist.name }).from(Specialist).where(inArray(Specialist.id, targetIds)).all()
    : [];
  const targetById = new Map(targets.map((t) => [t.id, t]));
  return links.map((l) => {
    const stats = summaries.get(l.id) || {};
    const target = l.targetSpecialistId ? targetById.get(l.targetSpecialistId) : null;
    return {
      ...l,
      url: appLink(`r_${l.code}`),
      target: target ? { id: target.id, publicId: toPublicId(target.id), name: target.name } : null,
      stats,
      // Сколько стоил один новый пользователь — главный показатель выгодности рекламы
      costPerUser: l.cost != null && stats.newUsers ? Math.round((l.cost / stats.newUsers) * 100) / 100 : null,
    };
  });
}

router.get('/referrals', async () => withLinkInfo(await db.select().from(ReferralLink).orderBy(desc(ReferralLink.createdAt)).all()));

router.get('/referrals/:id', async (req) => {
  const id = parseId(req.params.id);
  const link = id && await db.select().from(ReferralLink).where(eq(ReferralLink.id, id)).get();
  if (!link) throw notFound('Ссылка не найдена');
  const [withInfo] = await withLinkInfo([link]);
  return { ...withInfo, details: await referralDetails(link.id, clampDays(req.query.days)) };
});

router.post('/referrals', async (req) => {
  const body = req.body;
  const name = cleanText(body.name, 100);
  if (!name) throw badRequest('Укажите название ссылки');
  const codeTaken = async (c) => !!(await db.select().from(ReferralLink).where(eq(ReferralLink.code, c)).get());
  let code = cleanText(body.code, 40);
  if (code) {
    if (!CODE_RE.test(code)) throw badRequest('Код: от 2 до 40 символов — латиница, цифры, «_» или «-»');
    if (await codeTaken(code)) throw badRequest(`Код «${code}» уже занят`);
  } else {
    const base = slugify(name).slice(0, 36);
    code = base;
    for (let n = 2; await codeTaken(code); n += 1) code = `${base}-${n}`;
  }
  const [link] = await db.insert(ReferralLink).values({
    code,
    name,
    channel: cleanText(body.channel, 200),
    cost: cleanCost(body.cost),
    currency: cleanText(body.currency, 10),
    note: cleanText(body.note, 1000),
    targetSpecialistId: await cleanTarget(body.targetPublicId),
    archived: false,
    createdAt: new Date(),
  }).returning();
  const [withInfo] = await withLinkInfo([link]);
  return withInfo;
});

// Код ссылки не меняем: она уже может быть опубликована в рекламе
router.put('/referrals/:id', async (req) => {
  const id = parseId(req.params.id);
  if (!id) throw notFound('Ссылка не найдена');
  const body = req.body;
  const data = {
    name: cleanText(body.name, 100),
    channel: cleanText(body.channel, 200),
    cost: cleanCost(body.cost),
    currency: cleanText(body.currency, 10),
    note: cleanText(body.note, 1000),
    targetSpecialistId: await cleanTarget(body.targetPublicId),
    archived: body.archived === undefined ? undefined : !!body.archived,
  };
  if (data.name === null) throw badRequest('Название не может быть пустым');
  for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
  const [link] = Object.keys(data).length
    ? await db.update(ReferralLink).set(data).where(eq(ReferralLink.id, id)).returning()
    : [await db.select().from(ReferralLink).where(eq(ReferralLink.id, id)).get()];
  if (!link) throw notFound('Ссылка не найдена');
  const [withInfo] = await withLinkInfo([link]);
  return withInfo;
});

// Удаление: пришедшие по ссылке останутся, но будут «источник неизвестен»
router.delete('/referrals/:id', async (req) => {
  const id = parseId(req.params.id);
  const deleted = id ? await db.delete(ReferralLink).where(eq(ReferralLink.id, id)).returning() : [];
  if (!deleted.length) throw notFound('Ссылка не найдена');
  await db.update(TelegramUser).set({ referralLinkId: null }).where(eq(TelegramUser.referralLinkId, id)).run();
  return null;
});

/* ================= Бэкапы и фоновые задачи ================= */

router.get('/backup/status', async () => backupStatus());

// Копия уходит в служебный чат Telegram (в ней личные данные пользователей)
router.post('/backup/run', async () => sendBackupToTelegram('вручную из админки'));

// Выгрузка всех анкет в CSV (та же раскладка, что понимает «Импорт CSV»).
// Файл присылает бот в личный чат админу — скачивание файлов внутри Telegram
// работает не везде.
const CSV_COLUMNS = [
  'country', 'city', 'category', 'subcategory', 'name', 'role', 'category_icon', 'about', 'services',
  'contactsTelegram', 'contactsInstagram', 'contactsPhone', 'contactsWebsite', 'locationAddress',
  'status', 'verified', 'pro', 'boosted', 'public_id', 'online',
];
router.post('/backup/specialists-csv', async (req) => {
  const specialists = await withRelations(await db.select().from(Specialist).orderBy(asc(Specialist.id)).all());
  const yesNo = (v) => (v ? 'да' : 'нет');
  const list = (v) => (Array.isArray(v) ? v.join('|') : '');
  const rows = specialists.map((s) => [
    s.city ? s.city.country : '', s.city ? s.city.label : '', s.category ? s.category.label : '', s.subcategory ? s.subcategory.label : '',
    s.name, s.role, s.category ? s.category.icon : '', s.about, list(s.services),
    s.contactsTelegram, s.contactsInstagram, s.contactsPhone, s.contactsWebsite, s.locationAddress,
    s.status, yesNo(s.verified), yesNo(s.pro), yesNo(s.boosted), toPublicId(s.id), yesNo(s.worksOnline),
  ].map(csvCell).join(','));
  const date = new Date().toISOString().slice(0, 10);
  const fileName = `krug-specialists-${date}.csv`;
  // BOM в начале — чтобы Excel правильно показал русские буквы
  const bytes = utf8Bytes('﻿' + [CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n');
  try {
    await api.sendDocument({
      chat_id: req.user.id,
      document: new InputFile(bytes, fileName, { type: 'text/csv' }),
      caption: `Анкеты КРУГ: ${specialists.length} шт.`,
    });
  } catch (e) {
    throw new HttpError(502, 'Бот не смог отправить файл. Откройте чат с ботом и нажмите «Старт», затем попробуйте снова.');
  }
  return { ok: true, fileName, count: specialists.length };
});

router.get('/backup/restore-check', async () => ({ ...(await restoreCheck()), tables: Object.keys(TABLES) }));

router.post('/backup/restore-start', async () => restoreStart());

router.post('/backup/restore', async (req) => restoreChunk(String(req.body.table || ''), req.body.rows));

router.post('/backup/restore-finish', async () => restoreFinish());

router.post('/backup/reindex', async (req) => reindexSpecialists(Number(req.body.afterId) || 0, 100));

router.get('/backup/counts', async () => tableCounts());

router.get('/maintenance/status', async () => {
  const values = await getSettings(TASKS.map((t) => `task:${t.name}`));
  return TASKS.map((t) => {
    const ms = Number(values[`task:${t.name}`]) || 0;
    return { name: t.name, lastRunAt: ms ? new Date(ms) : null, everyMinutes: Math.round(t.every / 60000) };
  });
});

router.post('/maintenance/run', async () => ({ result: await runMaintenance() }));
