// Всё про данные анкеты в одном месте:
// - какие поля можно отдавать всем (публично) — без служебных и личных данных;
// - проверка и приведение к единому виду того, что присылают пользователи;
// - условия «видна в этом городе / в этой подкатегории»;
// - сохранение и удаление анкеты вместе со связанными записями (внешних ключей
//   в базе нет — целостность держит этот код).
import { db } from 'sdk';
import { eq, and, or, sql, inArray } from 'sdk/db';
import {
  Specialist, City, Category, Subcategory, Favorite, Recommendation, SpecialistEvent, ModerationLog, Payment,
} from '../schema.js';
import { badRequest, toPublicId } from './util.js';

export const PUBLISHED = eq(Specialist.status, 'published');

// Что видит любой посетитель. Telegram ID подавшего, правки на проверке, причины
// отказа, служебные даты и номер файла фото наружу не уходят.
export function toPublic(s) {
  return {
    id: s.id,
    name: s.name,
    role: s.role,
    about: s.about,
    services: Array.isArray(s.services) ? s.services : [],
    contactsTelegram: s.contactsTelegram,
    contactsInstagram: s.contactsInstagram,
    contactsPhone: s.contactsPhone,
    contactsWebsite: s.contactsWebsite,
    locationAddress: s.locationAddress,
    cityId: s.cityId,
    categoryId: s.categoryId,
    subcategoryId: s.subcategoryId,
    verified: !!s.verified,
    pro: !!s.pro,
    boosted: !!s.boosted,
    worksOnline: !!s.worksOnline,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    hasPhoto: !!s.photoFileId,
    recommendCount: s.recommendCount || 0,
    publicId: toPublicId(s.id),
  };
}

// Порядок в списках: буст (вперемешку, чтобы все забустившие получали показы
// поровну) → PRO → остальные: чаще рекомендуемые выше, затем подтверждённые, затем новые.
export function sortForDisplay(list) {
  const boosted = list.filter((s) => s.boosted);
  const pro = list.filter((s) => !s.boosted && s.pro);
  const rest = list.filter((s) => !s.boosted && !s.pro);
  for (let i = boosted.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [boosted[i], boosted[j]] = [boosted[j], boosted[i]];
  }
  const byRest = (a, b) => ((b.recommendCount || 0) - (a.recommendCount || 0))
    || (Number(b.verified) - Number(a.verified))
    || (new Date(b.createdAt) - new Date(a.createdAt));
  return [...boosted, ...pro.sort(byRest), ...rest.sort(byRest)];
}

/* ---------- контакты: приведение к единому виду ---------- */

// "@Name", "name", "t.me/name", "https://t.me/name" → "Name"
export function stripTelegram(value) {
  return String(value || '').trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?(t\.me|telegram\.me)\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
}
export function telegramHandle(value) {
  const s = stripTelegram(value);
  return /^[A-Za-z0-9_]{4,32}$/.test(s) ? s.toLowerCase() : null;
}
// "@name", "instagram.com/name/", "https://www.instagram.com/name?igsh=..." → "name"
export function instagramHandle(value) {
  if (!value) return null;
  const s = String(value).trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(s) ? s.toLowerCase() : null;
}
// Последние 9 цифр номера — так "+359 88 123 4567" и "0881234567" совпадут
export function phoneKey(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-9) : null;
}
// "https://www.Example.bg/page" → "example.bg"
export function websiteHost(value) {
  if (!value) return null;
  const s = String(value).trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : null;
}

/* ---------- проверка данных анкеты ---------- */

const LIMITS = { name: 100, about: 1500, service: 100, services: 20, address: 200, phone: 30, website: 200, extraSubcategories: 30 };

function optionalText(value, max, label) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${label}: неверный формат`);
  const s = value.trim();
  if (!s) return null;
  if (s.length > max) throw badRequest(`${label}: слишком длинно (максимум ${max} символов)`);
  return s;
}

// Проверяет поля анкеты из запроса и приводит их к единому виду.
// partial = true — для правки: проверяются только присланные поля.
export async function cleanListingInput(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};

  if (!partial || 'name' in b) {
    const name = optionalText(b.name, LIMITS.name, 'Имя');
    if (!name) throw badRequest('Укажите имя или название');
    out.name = name;
  }
  if ('about' in b) out.about = optionalText(b.about, LIMITS.about, 'Описание') || '';
  else if (!partial) out.about = '';

  if ('services' in b) {
    if (!Array.isArray(b.services)) throw badRequest('Услуги: неверный формат');
    const services = b.services.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
    if (services.length > LIMITS.services) throw badRequest(`Можно указать не больше ${LIMITS.services} услуг`);
    if (services.some((s) => s.length > LIMITS.service)) throw badRequest(`Название услуги — не длиннее ${LIMITS.service} символов`);
    out.services = services;
  } else if (!partial) {
    out.services = [];
  }

  if ('contactsTelegram' in b) {
    const raw = optionalText(b.contactsTelegram, 100, 'Telegram');
    if (raw) {
      if (!telegramHandle(raw)) throw badRequest('Telegram: укажите username, например @name');
      out.contactsTelegram = '@' + stripTelegram(raw);
    } else {
      out.contactsTelegram = null;
    }
  }
  if ('contactsInstagram' in b) {
    const raw = optionalText(b.contactsInstagram, 200, 'Instagram');
    if (raw) {
      const handle = instagramHandle(raw);
      if (!handle) throw badRequest('Instagram: укажите имя профиля, например @name');
      out.contactsInstagram = '@' + handle;
    } else {
      out.contactsInstagram = null;
    }
  }
  if ('contactsPhone' in b) {
    const raw = optionalText(b.contactsPhone, LIMITS.phone, 'Телефон');
    if (raw) {
      const digits = raw.replace(/\D/g, '');
      if (!/^[\d\s()+\-.]+$/.test(raw) || digits.length < 6 || digits.length > 15) {
        throw badRequest('Телефон: проверьте номер, например +359 88 123 4567');
      }
    }
    out.contactsPhone = raw;
  }
  if ('contactsWebsite' in b) {
    const raw = optionalText(b.contactsWebsite, LIMITS.website, 'Сайт');
    if (raw && (!websiteHost(raw) || /\s/.test(raw))) throw badRequest('Сайт: проверьте адрес, например example.bg');
    out.contactsWebsite = raw;
  }
  if ('locationAddress' in b) out.locationAddress = optionalText(b.locationAddress, LIMITS.address, 'Адрес');
  if ('worksOnline' in b) out.worksOnline = b.worksOnline === true;

  if (!partial || 'cityId' in b) {
    if (typeof b.cityId !== 'string' || !b.cityId) throw badRequest('Выберите город');
    const city = await db.select().from(City).where(eq(City.id, b.cityId)).get();
    if (!city) throw badRequest('Такого города нет в каталоге');
    out.cityId = city.id;
  }

  if (!partial) {
    if (typeof b.categoryId !== 'string' || typeof b.subcategoryId !== 'string') {
      throw badRequest('Выберите категорию и подкатегорию');
    }
    const sub = await db.select().from(Subcategory).where(eq(Subcategory.id, b.subcategoryId)).get();
    if (!sub || sub.categoryId !== b.categoryId) throw badRequest('Такой подкатегории нет в каталоге');
    out.categoryId = sub.categoryId;
    out.subcategoryId = sub.id;
    out.role = sub.label;
  }

  if ('extraSubcategories' in b) {
    if (!Array.isArray(b.extraSubcategories)) throw badRequest('Дополнительные подкатегории: неверный формат');
    const ids = [...new Set(b.extraSubcategories.filter((x) => typeof x === 'string'))];
    if (ids.length > LIMITS.extraSubcategories) throw badRequest(`Можно выбрать не больше ${LIMITS.extraSubcategories} дополнительных подкатегорий`);
    const found = ids.length ? await db.select({ id: Subcategory.id }).from(Subcategory).where(inArray(Subcategory.id, ids)).all() : [];
    if (found.length !== ids.length) throw badRequest('Такой подкатегории нет в каталоге');
    out.extraSubcategories = ids;
  }

  return out;
}

export function hasAnyContact(s) {
  return !!(s.contactsTelegram || s.contactsInstagram || s.contactsPhone || s.contactsWebsite);
}

/* ---------- условия для списков ---------- */

// «Анкета видна в этом городе»: её город — или она работает онлайн / по всей
// стране, и её город в той же стране.
export async function cityCondition(cityId) {
  if (!cityId) return null;
  const city = await db.select().from(City).where(eq(City.id, String(cityId))).get();
  if (!city) return eq(Specialist.cityId, String(cityId));
  return or(
    eq(Specialist.cityId, city.id),
    and(eq(Specialist.worksOnline, true),
      sql`${Specialist.cityId} IN (SELECT "id" FROM "City" WHERE "country" = ${city.country})`),
  );
}

// «Анкета в этой подкатегории»: основная — или дополнительная (только с PRO)
export function subcategoryCondition(subcategoryId) {
  const id = String(subcategoryId);
  return or(
    eq(Specialist.subcategoryId, id),
    and(eq(Specialist.pro, true), sql`instr(${Specialist.extraSubcategories}, ${JSON.stringify(id)}) > 0`),
  );
}

/* ---------- текст для поиска ---------- */

export function normalizeText(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е');
}

const SEARCH_FIELDS = ['name', 'role', 'about', 'services', 'categoryId', 'subcategoryId', 'cityId', 'extraSubcategories'];

async function labelsFor(s) {
  const subIds = [s.subcategoryId, ...(Array.isArray(s.extraSubcategories) ? s.extraSubcategories : [])].filter(Boolean);
  const [category, city, subs] = await Promise.all([
    s.categoryId ? db.select().from(Category).where(eq(Category.id, s.categoryId)).get() : null,
    s.cityId ? db.select().from(City).where(eq(City.id, s.cityId)).get() : null,
    subIds.length ? db.select().from(Subcategory).where(inArray(Subcategory.id, subIds)).all() : [],
  ]);
  const subLabel = new Map(subs.map((x) => [x.id, x.label]));
  return { category, city, subLabel };
}

export function buildSearchTexts(s, { category, city, subLabel }) {
  const main = [
    s.name, s.role, s.about, ...(Array.isArray(s.services) ? s.services : []),
    category && category.label, subLabel.get(s.subcategoryId), city && city.label,
  ].filter(Boolean).join(' \n ');
  const extra = (Array.isArray(s.extraSubcategories) ? s.extraSubcategories : [])
    .map((id) => subLabel.get(id)).filter(Boolean).join(' \n ');
  return { searchText: normalizeText(main), extraSearchText: normalizeText(extra) };
}

export async function refreshSearchText(id) {
  const s = await loadSpecialist(id);
  if (!s) return;
  const texts = buildSearchTexts(s, await labelsFor(s));
  await db.update(Specialist).set(texts).where(eq(Specialist.id, id)).run();
}

// Пересчитать поиск и счётчики рекомендаций у анкет с id > afterId (порциями).
// Нужно после восстановления из бэкапа и после переименования категорий/городов.
export async function reindexSpecialists(afterId = 0, limit = 100) {
  const rows = await db.select().from(Specialist).where(sql`${Specialist.id} > ${afterId}`)
    .orderBy(Specialist.id).limit(limit).all();
  if (!rows.length) return { done: true, lastId: afterId, count: 0 };
  const [categories, cities, subcategories, recs] = await Promise.all([
    db.select().from(Category).all(),
    db.select().from(City).all(),
    db.select().from(Subcategory).all(),
    db.all(sql`SELECT "specialistId" AS id, COUNT(*) AS n FROM "Recommendation"
      WHERE "specialistId" > ${afterId} AND "specialistId" <= ${rows[rows.length - 1].id} GROUP BY 1`),
  ]);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const cityById = new Map(cities.map((c) => [c.id, c]));
  const subLabel = new Map(subcategories.map((x) => [x.id, x.label]));
  const recById = new Map(recs.map((r) => [Number(r.id), Number(r.n)]));
  for (const s of rows) {
    const texts = buildSearchTexts(s, { category: catById.get(s.categoryId), city: cityById.get(s.cityId), subLabel });
    await db.update(Specialist).set({ ...texts, recommendCount: recById.get(s.id) || 0 }).where(eq(Specialist.id, s.id)).run();
  }
  return { done: rows.length < limit, lastId: rows[rows.length - 1].id, count: rows.length };
}

/* ---------- чтение и запись ---------- */

export async function loadSpecialist(id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.select().from(Specialist).where(eq(Specialist.id, id)).get();
}

export async function loadPublished(id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.select().from(Specialist).where(and(eq(Specialist.id, id), PUBLISHED)).get();
}

// Сохраняет изменения анкеты (как раньше Prisma — с обновлением updatedAt)
// и при необходимости пересчитывает текст для поиска. Возвращает новую версию.
export async function saveSpecialist(id, data) {
  const [updated] = await db.update(Specialist).set({ ...data, updatedAt: new Date() })
    .where(eq(Specialist.id, id)).returning();
  if (updated && SEARCH_FIELDS.some((k) => k in data)) {
    await refreshSearchText(id);
  }
  return updated || null;
}

export async function createSpecialist(data) {
  const now = new Date();
  const [created] = await db.insert(Specialist).values({ ...data, createdAt: now, updatedAt: now }).returning();
  await refreshSearchText(created.id);
  return created;
}

export async function refreshRecommendCount(id) {
  const n = await db.$count(Recommendation, eq(Recommendation.specialistId, id));
  await db.update(Specialist).set({ recommendCount: n }).where(eq(Specialist.id, id)).run();
  return n;
}

// Удаление анкеты со всем, что к ней относится. История платежей остаётся —
// у платежа просто пропадает ссылка на анкету (имя сохранено в specialistName).
export async function deleteSpecialist(id) {
  await db.delete(Favorite).where(eq(Favorite.specialistId, id)).run();
  await db.delete(Recommendation).where(eq(Recommendation.specialistId, id)).run();
  await db.delete(SpecialistEvent).where(eq(SpecialistEvent.specialistId, id)).run();
  await db.delete(ModerationLog).where(eq(ModerationLog.specialistId, id)).run();
  await db.update(Payment).set({ specialistId: null }).where(eq(Payment.specialistId, id)).run();
  await db.delete(Specialist).where(eq(Specialist.id, id)).run();
}

// Подмешивает категорию, подкатегорию и город (как include в Prisma)
export async function withRelations(list) {
  if (!list.length) return [];
  const [categories, subcategories, cities] = await Promise.all([
    db.select().from(Category).all(),
    db.select().from(Subcategory).all(),
    db.select().from(City).all(),
  ]);
  const cat = new Map(categories.map((x) => [x.id, x]));
  const sub = new Map(subcategories.map((x) => [x.id, x]));
  const city = new Map(cities.map((x) => [x.id, x]));
  return list.map((s) => ({
    ...s,
    category: cat.get(s.categoryId) || null,
    subcategory: sub.get(s.subcategoryId) || null,
    city: s.cityId ? city.get(s.cityId) || null : null,
  }));
}

// Служебные поля для поиска клиенту не нужны (в админке и кабинете)
export function withoutSearch(s) {
  const { searchText, extraSearchText, ...rest } = s;
  return rest;
}
