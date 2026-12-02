// Сообщения специалистам от бота:
// - за 3 дня до конца PRO или буста — напоминание с кнопкой «Продлить»;
// - раз в неделю (по понедельникам) — сколько людей посмотрели анкету.
// Сообщения уходят только днём по времени Софии, чтобы никого не будить.
// Запускается фоновыми задачами (lib/maintenance.js) — небольшими порциями,
// чтобы один запуск не длился слишком долго.
import { db } from 'sdk';
import { and, eq, gt, gte, lte, isNotNull, inArray, sql, asc, count } from 'sdk/db';
import { Specialist, SpecialistEvent } from '../schema.js';
import { appLink } from './config.js';
import { sendMessage, openAppButton } from './telegram.js';
import { getSetting, setSetting } from './settings.js';
import { DAY_MS, formatDate, plural, sofiaParts } from './util.js';
import { atOrAfter, after, atOrBefore } from './dates.js';

const REMIND_BEFORE_MS = 3 * DAY_MS;
const BATCH = 25; // сколько сообщений максимум за один запуск

export function isDaytime(date = new Date()) {
  const { hour } = sofiaParts(date);
  return hour >= 10 && hour < 20;
}

const owned = () => and(eq(Specialist.verified, true), eq(Specialist.status, 'published'), isNotNull(Specialist.telegramUserId));

export async function remindExpiring() {
  const now = new Date();
  const soon = new Date(now.getTime() + REMIND_BEFORE_MS);
  let sent = 0;

  // PRO-подписка продлевается сама — напоминаем только о разовом PRO
  const pro = await db.select().from(Specialist).where(and(owned(), eq(Specialist.pro, true),
    eq(Specialist.proRecurring, false), after(Specialist.proExpiresAt, now), atOrBefore(Specialist.proExpiresAt, soon))).all();
  for (const s of pro) {
    if (sent >= BATCH) return sent;
    if (s.proReminderFor && s.proReminderFor.getTime() === s.proExpiresAt.getTime()) continue;
    const ok = await sendMessage(
      s.telegramUserId,
      `⏳ PRO для анкеты «${s.name}» закончится ${formatDate(s.proExpiresAt, { year: false })}. После этого анкета опустится ниже в списке, а полная статистика закроется.`,
      openAppButton('Продлить PRO', appLink(`cab_${s.id}_pro`)),
    );
    sent += 1;
    if (ok) await db.update(Specialist).set({ proReminderFor: s.proExpiresAt }).where(eq(Specialist.id, s.id)).run();
  }

  const boosts = await db.select().from(Specialist).where(and(owned(), eq(Specialist.boosted, true),
    after(Specialist.boostedUntil, now), atOrBefore(Specialist.boostedUntil, soon))).all();
  for (const s of boosts) {
    if (sent >= BATCH) return sent;
    if (s.boostReminderFor && s.boostReminderFor.getTime() === s.boostedUntil.getTime()) continue;
    const ok = await sendMessage(
      s.telegramUserId,
      `⏳ Буст анкеты «${s.name}» закончится ${formatDate(s.boostedUntil, { year: false })}. Продлите, чтобы анкета оставалась в начале списка.`,
      openAppButton('Продлить буст', appLink(`cab_${s.id}_boost`)),
    );
    sent += 1;
    if (ok) await db.update(Specialist).set({ boostReminderFor: s.boostedUntil }).where(eq(Specialist.id, s.id)).run();
  }
  return sent;
}

// Номер недели вида "2026-W40" — чтобы отправить сводку ровно один раз в неделю
export function weekKey(date = new Date()) {
  const { date: ymd } = sofiaParts(date);
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7; // понедельник = 0
  d.setUTCDate(d.getUTCDate() - day + 3); // четверг этой недели
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round((d - firstThursday) / (7 * DAY_MS));
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const DIGEST_KEY = 'weekly_digest_progress'; // "<неделя>|<последний обработанный владелец>|done"

// Недельная сводка по понедельникам. Владельцы обрабатываются по порядку
// порциями; прогресс сохраняется, поэтому сводка не уйдёт человеку дважды.
export async function sendWeeklyDigest(now = new Date()) {
  if (sofiaParts(now).weekday !== 1) return 0;
  const week = weekKey(now);
  const [doneWeek, lastOwner = '', status] = String(await getSetting(DIGEST_KEY) || '').split('|');
  if (doneWeek === week && status === 'done') return 0;
  const afterOwner = doneWeek === week ? lastOwner : '';

  const owners = await db.select({ id: Specialist.telegramUserId }).from(Specialist)
    .where(and(owned(), sql`${Specialist.telegramUserId} > ${afterOwner}`))
    .groupBy(Specialist.telegramUserId)
    .orderBy(asc(Specialist.telegramUserId)).limit(BATCH).all();
  if (!owners.length) {
    await setSetting(DIGEST_KEY, `${week}|${afterOwner}|done`);
    return 0;
  }
  const ownerIds = owners.map((o) => o.id);
  const specialists = await db.select().from(Specialist)
    .where(and(owned(), inArray(Specialist.telegramUserId, ownerIds))).all();
  const since = now.getTime() - 7 * DAY_MS;
  const ids = specialists.map((s) => s.id);
  const counts = ids.length ? await db.select({ id: SpecialistEvent.specialistId, type: SpecialistEvent.type, n: count() })
    .from(SpecialistEvent)
    .where(and(atOrAfter(SpecialistEvent.createdAt, since), inArray(SpecialistEvent.type, ['view', 'contact']),
      inArray(SpecialistEvent.specialistId, ids)))
    .groupBy(SpecialistEvent.specialistId, SpecialistEvent.type).all() : [];
  const stat = (id, type) => Number((counts.find((c) => Number(c.id) === id && c.type === type) || { n: 0 }).n);

  // Сначала отмечаем прогресс — даже если отправка прервётся, сводка не уйдёт второй раз
  await setSetting(DIGEST_KEY, `${week}|${ownerIds[ownerIds.length - 1]}|${owners.length < BATCH ? 'done' : 'progress'}`);

  let sent = 0;
  for (const ownerId of ownerIds) {
    // Одно сообщение на владельца, даже если у него несколько анкет
    const list = specialists.filter((s) => s.telegramUserId === ownerId)
      .map((s) => ({ ...s, views: stat(s.id, 'view'), contacts: stat(s.id, 'contact') }))
      .filter((s) => s.views > 0);
    if (!list.length) continue;
    // Число нажатий на контакты — только при активном PRO или бусте
    const lines = list.map((s) => {
      const views = `${s.views} ${plural(s.views, 'просмотр', 'просмотра', 'просмотров')}`;
      const full = s.pro || s.boosted;
      return `«${s.name}»: ${views}${full ? `, ${s.contacts} ${plural(s.contacts, 'нажатие', 'нажатия', 'нажатий')} на контакты` : ''}`;
    });
    const anyLimited = list.some((s) => !s.pro && !s.boosted);
    const text = [
      list.length > 1 ? '📊 Ваши анкеты за неделю' : '📊 Ваша анкета за неделю',
      '',
      ...lines,
      ...(anyLimited ? ['', 'Сколько людей нажали на ваши контакты — в полной статистике с PRO или бустом.'] : []),
    ].join('\n');
    await sendMessage(ownerId, text, openAppButton('Открыть статистику', appLink(`cab_${list[0].id}_stats`)));
    sent += 1;
  }
  return sent;
}

export async function runNotifications(now = new Date()) {
  if (!isDaytime(now)) return { skipped: 'ночь' };
  const reminders = await remindExpiring();
  const digest = await sendWeeklyDigest(now);
  return { reminders, digest };
}

// Снять истёкшие PRO/буст. PRO-подписку Telegram продлевает сам, но оплата может
// прийти чуть позже срока — подписке даём сутки запаса, чтобы PRO не мигал.
export async function expireStatuses() {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const touched = { updatedAt: now };
  await db.update(Specialist).set({ pro: false, ...touched })
    .where(and(eq(Specialist.pro, true), eq(Specialist.proRecurring, false), sql`${Specialist.proExpiresAt} < ${now.getTime()}`)).run();
  await db.update(Specialist).set({ pro: false, proRecurring: false, ...touched })
    .where(and(eq(Specialist.pro, true), eq(Specialist.proRecurring, true), sql`${Specialist.proExpiresAt} < ${dayAgo.getTime()}`)).run();
  await db.update(Specialist).set({ boosted: false, ...touched })
    .where(and(eq(Specialist.boosted, true), sql`${Specialist.boostedUntil} < ${now.getTime()}`)).run();
}
