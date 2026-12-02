// Расчёты статистики: для админки и для владельца анкеты в кабинете.
// Только чтение. Дни и часы — по времени Софии (см. util.js), в SQLite это
// делается выражением «время + 2 или 3 часа» с точными датами перехода на летнее время.
import { db } from 'sdk';
import { and, eq, gte, desc, sql, count, sum, inArray } from 'sdk/db';
import {
  SpecialistEvent, Favorite, TelegramUser, AppOpen, Payment, Specialist, Subcategory, Category, City,
} from '../schema.js';
import { DAY_MS, dstRanges, sofiaParts, sofiaMidnightUtc } from './util.js';
import { normalizeText } from './specialists.js';
import { atOrAfter } from './dates.js';

export function clampDays(value, fallback = 30) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, 365);
}
export function daysAgo(days) {
  return Date.now() - days * DAY_MS;
}
const num = (v) => Number(v) || 0;

// Местное время (мс) для столбца с датой — SQL-выражение. Имена столбцов —
// наши константы, числа считает код, ввода пользователя здесь нет.
function localMs(column) {
  const year = new Date().getUTCFullYear();
  const summer = dstRanges(2023, year + 1)
    .map(([s, e]) => `(${column} >= ${s} AND ${column} < ${e})`).join(' OR ');
  return `(${column} + CASE WHEN ${summer} THEN 10800000 ELSE 7200000 END)`;
}
const dayExpr = (column) => `strftime('%Y-%m-%d', ${localMs(column)} / 1000, 'unixepoch')`;
const hourExpr = (column) => `CAST(strftime('%H', ${localMs(column)} / 1000, 'unixepoch') AS INTEGER)`;
const weekdayExpr = (column) => `CAST(strftime('%w', ${localMs(column)} / 1000, 'unixepoch') AS INTEGER)`;

// Даты за последние N дней (включая сегодня), от старых к новым — чтобы на
// графике были и дни без событий (с нулём).
function lastDays(days) {
  const today = new Date(`${sofiaParts().date}T00:00:00Z`);
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) out.push(new Date(today.getTime() - i * DAY_MS).toISOString().slice(0, 10));
  return out;
}
// Начало периода «последние N дней по местному календарю» в мс UTC
function periodStart(days) {
  return sofiaMidnightUtc(lastDays(days)[0]);
}

// Счётчик по дням: { 'ГГГГ-ММ-ДД': число }
async function countByDay(tableName, days, { where = sql`1 = 1`, distinct = null, column = '"createdAt"' } = {}) {
  const countSql = distinct ? `COUNT(DISTINCT ${distinct})` : 'COUNT(*)';
  const rows = await db.all(sql`SELECT ${sql.raw(dayExpr(column))} AS day, ${sql.raw(countSql)} AS n
    FROM ${sql.raw(`"${tableName}"`)}
    WHERE ${sql.raw(column)} >= ${periodStart(days)} AND ${where}
    GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [r.day, num(r.n)]));
}

function mergeSeries(days, series) {
  return lastDays(days).map((date) => {
    const row = { date };
    for (const [name, map] of Object.entries(series)) row[name] = map[date] || 0;
    return row;
  });
}

function percent(part, whole) {
  return whole ? Math.min(100, Math.round((part / whole) * 1000) / 10) : 0;
}
function toCountMap(rows, key) {
  return Object.fromEntries(rows.map((r) => [r[key] || 'unknown', num(r.n)]));
}

/* ================= Статистика одной анкеты ================= */

export async function specialistStats(specialistId, periodDays = 30) {
  const days = clampDays(periodDays);
  const since = daysAgo(days);
  const E = SpecialistEvent;
  const mine = eq(E.specialistId, specialistId);
  const of = (type, from) => and(mine, eq(E.type, type), ...(from ? [atOrAfter(E.createdAt, from)] : []));
  const idSql = sql`"specialistId" = ${specialistId}`;

  const [
    viewsTotal, views7d, viewsPeriod, unique,
    contactsTotal, contactsPeriod, sharesTotal, sharesPeriod,
    favorites, sources, dailyViews, dailyContacts,
  ] = await Promise.all([
    db.$count(E, of('view')),
    db.$count(E, of('view', daysAgo(7))),
    db.$count(E, of('view', since)),
    db.get(sql`SELECT
        COUNT(DISTINCT CASE WHEN "type" = 'view' THEN "telegramUserId" END) AS total,
        COUNT(DISTINCT CASE WHEN "type" = 'view' AND "createdAt" >= ${since} THEN "telegramUserId" END) AS period,
        COUNT(DISTINCT CASE WHEN "type" = 'contact' AND "createdAt" >= ${since} THEN "telegramUserId" END) AS contacters
      FROM "SpecialistEvent" WHERE ${idSql}`),
    db.$count(E, of('contact')),
    db.select({ detail: E.detail, n: count() }).from(E).where(of('contact', since)).groupBy(E.detail).all(),
    db.$count(E, of('share')),
    db.$count(E, of('share', since)),
    db.$count(Favorite, eq(Favorite.specialistId, specialistId)),
    db.select({ source: E.source, n: count() }).from(E).where(of('view', since)).groupBy(E.source).all(),
    countByDay('SpecialistEvent', days, { where: sql`${idSql} AND "type" = 'view'` }),
    countByDay('SpecialistEvent', days, { where: sql`${idSql} AND "type" = 'contact'` }),
  ]);

  const contactsByType = toCountMap(contactsPeriod, 'detail');
  const contactsInPeriod = Object.values(contactsByType).reduce((a, b) => a + b, 0);
  const u = unique || {};
  return {
    periodDays: days,
    views: { total: viewsTotal, last7d: views7d, period: viewsPeriod },
    uniqueViewers: { total: num(u.total), period: num(u.period) },
    contacts: { total: contactsTotal, period: contactsInPeriod, byType: contactsByType },
    shares: { total: sharesTotal, period: sharesPeriod },
    favorites,
    // Какая доля посмотревших людей нажала хоть на один контакт
    contactRate: percent(num(u.contacters), num(u.period)),
    sources: toCountMap(sources, 'source'),
    daily: mergeSeries(days, { views: dailyViews, contacts: dailyContacts }),
  };
}

/* ================= Общая статистика приложения (админка) ================= */

// Поисковые запросы из разных лет могли сохраняться с большими буквами —
// склеиваем «Врач» и «врач» уже здесь (SQLite не умеет менять регистр кириллицы).
function mergeQueries(rows, withResults) {
  const map = new Map();
  for (const r of rows) {
    const key = normalizeText(String(r.query || '').trim());
    const cur = map.get(key) || { query: key, n: 0, users: 0, rsum: 0 };
    cur.n += num(r.n);
    cur.users += num(r.users);
    cur.rsum += num(r.rsum);
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.n - a.n).slice(0, 30).map((r) => (withResults
    ? { query: r.query, n: r.n, users: r.users, results: r.n ? Math.round(r.rsum / r.n) : 0 }
    : { query: r.query, n: r.n, users: r.users }));
}

export async function appAnalytics(periodDays = 30) {
  const days = clampDays(periodDays);
  const since = daysAgo(days);
  const weekAgo = daysAgo(7);
  const dayAgo = daysAgo(1);
  const start = periodStart(days);
  const E = SpecialistEvent;

  const [
    usersTotal, newUsers, sourcesRows, active,
    opens, views, contacts, shares, funnel,
    dailyNew, dailyActive, dailyOpens, dailyViews, dailyContacts,
    hourRows, weekdayRows, topSpecialistRows,
    searchRows, zeroRows, topSubcategoryRows,
    platformRows, languageRows, retention, paymentsRows, newSpecialists,
  ] = await Promise.all([
    db.$count(TelegramUser),
    db.$count(TelegramUser, atOrAfter(TelegramUser.firstSeenAt, since)),
    db.select({ firstSource: TelegramUser.firstSource, n: count() }).from(TelegramUser)
      .where(atOrAfter(TelegramUser.firstSeenAt, since)).groupBy(TelegramUser.firstSource).all(),
    db.get(sql`SELECT
        COUNT(DISTINCT CASE WHEN "createdAt" >= ${dayAgo} THEN "telegramUserId" END) AS d1,
        COUNT(DISTINCT CASE WHEN "createdAt" >= ${weekAgo} THEN "telegramUserId" END) AS d7,
        COUNT(DISTINCT "telegramUserId") AS period
      FROM "AppOpen" WHERE "createdAt" >= ${since}`),
    db.$count(AppOpen, atOrAfter(AppOpen.createdAt, since)),
    db.$count(E, and(eq(E.type, 'view'), atOrAfter(E.createdAt, since))),
    db.$count(E, and(eq(E.type, 'contact'), atOrAfter(E.createdAt, since))),
    db.$count(E, and(eq(E.type, 'share'), atOrAfter(E.createdAt, since))),
    // Воронка: открыли приложение → посмотрели анкету → нажали на контакт (разные люди)
    db.get(sql`SELECT
        (SELECT COUNT(DISTINCT "telegramUserId") FROM "AppOpen" WHERE "createdAt" >= ${since}) AS opened,
        (SELECT COUNT(DISTINCT "telegramUserId") FROM "SpecialistEvent" WHERE "type" = 'view' AND "createdAt" >= ${since}) AS viewed,
        (SELECT COUNT(DISTINCT "telegramUserId") FROM "SpecialistEvent" WHERE "type" = 'contact' AND "createdAt" >= ${since}) AS contacted`),
    countByDay('TelegramUser', days, { column: '"firstSeenAt"' }),
    countByDay('AppOpen', days, { distinct: '"telegramUserId"' }),
    countByDay('AppOpen', days),
    countByDay('SpecialistEvent', days, { where: sql`"type" = 'view'` }),
    countByDay('SpecialistEvent', days, { where: sql`"type" = 'contact'` }),
    // Когда люди заходят — помогает выбрать время для рекламного поста
    db.all(sql`SELECT ${sql.raw(hourExpr('"createdAt"'))} AS hour, COUNT(*) AS n
      FROM "AppOpen" WHERE "createdAt" >= ${start} GROUP BY 1`),
    db.all(sql`SELECT ${sql.raw(weekdayExpr('"createdAt"'))} AS dow, COUNT(*) AS n
      FROM "AppOpen" WHERE "createdAt" >= ${start} GROUP BY 1`),
    db.all(sql`SELECT "specialistId" AS id,
        SUM(CASE WHEN "type" = 'view' THEN 1 ELSE 0 END) AS views,
        COUNT(DISTINCT CASE WHEN "type" = 'view' THEN "telegramUserId" END) AS viewers,
        SUM(CASE WHEN "type" = 'contact' THEN 1 ELSE 0 END) AS contacts,
        COUNT(DISTINCT CASE WHEN "type" = 'contact' THEN "telegramUserId" END) AS contacters,
        SUM(CASE WHEN "type" = 'share' THEN 1 ELSE 0 END) AS shares
      FROM "SpecialistEvent" WHERE "createdAt" >= ${since}
      GROUP BY 1 ORDER BY views DESC, contacts DESC LIMIT 30`),
    db.all(sql`SELECT trim("query") AS query, COUNT(*) AS n, COUNT(DISTINCT "telegramUserId") AS users,
        SUM("resultsCount") AS rsum
      FROM "SearchLog" WHERE "kind" = 'text' AND "createdAt" >= ${since}
      GROUP BY 1 ORDER BY n DESC LIMIT 300`),
    db.all(sql`SELECT trim("query") AS query, COUNT(*) AS n, COUNT(DISTINCT "telegramUserId") AS users
      FROM "SearchLog" WHERE "kind" = 'text' AND "resultsCount" = 0 AND "createdAt" >= ${since}
      GROUP BY 1 ORDER BY n DESC LIMIT 300`),
    db.all(sql`SELECT "subcategoryId" AS id, COUNT(*) AS n, COUNT(DISTINCT "telegramUserId") AS users,
        SUM(CASE WHEN "resultsCount" = 0 THEN 1 ELSE 0 END) AS empty
      FROM "SearchLog" WHERE "kind" = 'subcategory' AND "createdAt" >= ${since}
      GROUP BY 1 ORDER BY n DESC LIMIT 30`),
    db.all(sql`SELECT COALESCE("platform", 'unknown') AS platform, COUNT(DISTINCT "telegramUserId") AS users
      FROM "AppOpen" WHERE "createdAt" >= ${since} GROUP BY 1 ORDER BY users DESC`),
    db.select({ languageCode: TelegramUser.languageCode, n: count() }).from(TelegramUser).groupBy(TelegramUser.languageCode).all(),
    // Удержание: из пришедших в этот период (не сегодня) — сколько вернулись хотя бы на следующий день
    db.get(sql`SELECT COUNT(*) AS total,
        SUM(CASE WHEN "lastSeenAt" >= "firstSeenAt" + ${DAY_MS} THEN 1 ELSE 0 END) AS returned
      FROM "TelegramUser" WHERE "firstSeenAt" >= ${since} AND "firstSeenAt" < ${dayAgo}`),
    db.select({ type: Payment.type, n: count(), stars: sum(Payment.starsAmount) }).from(Payment)
      .where(atOrAfter(Payment.createdAt, since)).groupBy(Payment.type).all(),
    db.$count(Specialist, atOrAfter(Specialist.createdAt, since)),
  ]);

  // Подписываем анкеты и подкатегории человеческими названиями
  const specIds = topSpecialistRows.map((r) => num(r.id));
  const subIds = topSubcategoryRows.map((r) => r.id).filter(Boolean);
  const [specialists, subcategories, categories, cities] = await Promise.all([
    specIds.length ? db.select().from(Specialist).where(inArray(Specialist.id, specIds)).all() : [],
    subIds.length ? db.select().from(Subcategory).where(inArray(Subcategory.id, subIds)).all() : [],
    db.select().from(Category).all(),
    db.select().from(City).all(),
  ]);
  const specById = new Map(specialists.map((s) => [s.id, s]));
  const subById = new Map(subcategories.map((s) => [s.id, s]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const cityById = new Map(cities.map((c) => [c.id, c]));

  const hours = Array.from({ length: 24 }, (_, h) => num((hourRows.find((r) => num(r.hour) === h) || {}).n));
  // Неделя с понедельника: в SQLite воскресенье = 0
  const weekdays = Array.from({ length: 7 }, (_, i) => num((weekdayRows.find((r) => num(r.dow) === (i + 1) % 7) || {}).n));
  const a = active || {};
  const f = funnel || {};
  const ret = retention || {};

  return {
    periodDays: days,
    users: {
      total: usersTotal,
      newInPeriod: newUsers,
      active24h: num(a.d1),
      active7d: num(a.d7),
      activeInPeriod: num(a.period),
      newBySource: toCountMap(sourcesRows, 'firstSource'),
      retention: { total: num(ret.total), returned: num(ret.returned) },
    },
    totals: { opens, views, contacts, shares, newSpecialists },
    funnel: { opened: num(f.opened), viewed: num(f.viewed), contacted: num(f.contacted) },
    daily: mergeSeries(days, {
      newUsers: dailyNew, activeUsers: dailyActive, opens: dailyOpens, views: dailyViews, contacts: dailyContacts,
    }),
    hours,
    weekdays,
    topSpecialists: topSpecialistRows.map((r) => {
      const s = specById.get(num(r.id)) || {};
      const city = s.cityId ? cityById.get(s.cityId) : null;
      return {
        id: num(r.id),
        views: num(r.views),
        viewers: num(r.viewers),
        contacts: num(r.contacts),
        contacters: num(r.contacters),
        shares: num(r.shares),
        name: s.name || `Анкета #${r.id}`,
        role: s.role || '',
        city: city ? city.label : '',
        pro: !!s.pro,
        boosted: !!s.boosted,
        verified: !!s.verified,
        contactRate: percent(num(r.contacters), num(r.viewers)),
      };
    }),
    topSearches: mergeQueries(searchRows, true),
    zeroSearches: mergeQueries(zeroRows, false),
    topSubcategories: topSubcategoryRows.map((r) => {
      const s = subById.get(r.id);
      const c = s ? catById.get(s.categoryId) : null;
      return { id: r.id, n: num(r.n), users: num(r.users), empty: num(r.empty), label: s ? `${c ? c.label : ''} → ${s.label}` : r.id || '—' };
    }),
    platforms: platformRows.map((r) => ({ platform: r.platform, users: num(r.users) })),
    languages: languageRows
      .map((r) => ({ language: r.languageCode || 'unknown', users: num(r.n) }))
      .sort((x, y) => y.users - x.users),
    payments: paymentsRows.map((p) => ({ type: p.type, count: num(p.n), stars: num(p.stars) })),
  };
}

/* ================= Рекламные ссылки ================= */

export async function referralSummaries() {
  const weekAgo = daysAgo(7);
  const rows = await db.all(sql`SELECT l."id" AS id,
      (SELECT COUNT(*) FROM "AppOpen" o WHERE o."referralLinkId" = l."id") AS opens,
      (SELECT COUNT(DISTINCT o."telegramUserId") FROM "AppOpen" o WHERE o."referralLinkId" = l."id") AS openers,
      (SELECT COUNT(*) FROM "TelegramUser" u WHERE u."referralLinkId" = l."id") AS "newUsers",
      (SELECT COUNT(*) FROM "TelegramUser" u WHERE u."referralLinkId" = l."id"
         AND u."lastSeenAt" >= u."firstSeenAt" + ${DAY_MS}) AS returned,
      (SELECT COUNT(*) FROM "TelegramUser" u WHERE u."referralLinkId" = l."id"
         AND u."lastSeenAt" >= ${weekAgo}) AS "active7d",
      (SELECT COUNT(DISTINCT e."telegramUserId") FROM "SpecialistEvent" e
         JOIN "TelegramUser" u ON u."id" = e."telegramUserId"
         WHERE u."referralLinkId" = l."id" AND e."type" = 'view') AS viewers,
      (SELECT COUNT(DISTINCT e."telegramUserId") FROM "SpecialistEvent" e
         JOIN "TelegramUser" u ON u."id" = e."telegramUserId"
         WHERE u."referralLinkId" = l."id" AND e."type" = 'contact') AS contacted,
      (SELECT COUNT(*) FROM "Specialist" s
         JOIN "TelegramUser" u ON u."id" = s."telegramUserId"
         WHERE u."referralLinkId" = l."id") AS specialists,
      (SELECT COALESCE(SUM(p."starsAmount"), 0) FROM "Payment" p
         JOIN "Specialist" s ON s."id" = p."specialistId"
         JOIN "TelegramUser" u ON u."id" = s."telegramUserId"
         WHERE u."referralLinkId" = l."id") AS stars
    FROM "ReferralLink" l`);
  const out = new Map();
  for (const r of rows) {
    const clean = {};
    for (const [k, v] of Object.entries(r)) clean[k] = num(v);
    out.set(num(r.id), clean);
  }
  return out;
}

export async function referralDetails(linkId, periodDays = 30) {
  const days = clampDays(periodDays);
  const idSql = sql`"referralLinkId" = ${linkId}`;
  const [dailyOpens, dailyNew, platforms, users, topViewed] = await Promise.all([
    countByDay('AppOpen', days, { where: idSql }),
    countByDay('TelegramUser', days, { where: idSql, column: '"firstSeenAt"' }),
    db.all(sql`SELECT COALESCE("platform", 'unknown') AS platform, COUNT(DISTINCT "telegramUserId") AS users
      FROM "AppOpen" WHERE ${idSql} GROUP BY 1 ORDER BY users DESC`),
    db.select({
      id: TelegramUser.id, username: TelegramUser.username, firstName: TelegramUser.firstName,
      lastName: TelegramUser.lastName, languageCode: TelegramUser.languageCode,
      firstSeenAt: TelegramUser.firstSeenAt, lastSeenAt: TelegramUser.lastSeenAt,
    }).from(TelegramUser).where(eq(TelegramUser.referralLinkId, linkId))
      .orderBy(desc(TelegramUser.firstSeenAt)).limit(200).all(),
    db.all(sql`SELECT e."specialistId" AS id, s."name" AS name, COUNT(*) AS views
      FROM "SpecialistEvent" e
      JOIN "TelegramUser" u ON u."id" = e."telegramUserId"
      JOIN "Specialist" s ON s."id" = e."specialistId"
      WHERE u."referralLinkId" = ${linkId} AND e."type" = 'view'
      GROUP BY 1, 2 ORDER BY views DESC LIMIT 10`),
  ]);
  return {
    periodDays: days,
    daily: mergeSeries(days, { opens: dailyOpens, newUsers: dailyNew }),
    platforms: platforms.map((r) => ({ platform: r.platform, users: num(r.users) })),
    users,
    topViewed: topViewed.map((r) => ({ id: num(r.id), name: r.name, views: num(r.views) })),
  };
}
