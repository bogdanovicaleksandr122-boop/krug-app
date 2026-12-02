// Все запросы мини-приложения (раньше — /api/... на Railway). Порядок и смысл
// проверок — те же, что были. Вход проверяет сама платформа: каждый вызов
// приходит с проверенными данными Telegram (req.user).
import { db, api, InputFile, BotApiError } from 'sdk';
import { and, or, eq, desc, asc, inArray, isNull, isNotNull, sql } from 'sdk/db';
import {
  Category, Subcategory, City, Specialist, Favorite, Recommendation, SupportMessage, SearchLog,
  TelegramUser, AppOpen, ReferralLink, SpecialistEvent,
} from '../../schema.js';
import { Router } from '../router.js';
import { SUPPORT_CHAT_ID, FILE_RELAY_CHAT_ID, appLink, isAdmin } from '../config.js';
import { HttpError, badRequest, forbidden, notFound, parseId, DAY_MS, toPublicId } from '../util.js';
import {
  PUBLISHED, toPublic, sortForDisplay, cleanListingInput, hasAnyContact, cityCondition, subcategoryCondition,
  telegramHandle, instagramHandle, phoneKey, websiteHost, loadSpecialist, loadPublished, saveSpecialist,
  createSpecialist, deleteSpecialist, refreshRecommendCount, normalizeText,
} from '../specialists.js';
import { searchSpecialists } from '../search.js';
import { getPrices } from '../prices.js';
import { seedIfEmpty } from '../seed.js';
import { uploadPhoto, readPhoto, decodeImage } from '../photos.js';
import { specialistStats } from '../analytics.js';
import { cancelProSubscription } from '../subscriptions.js';
import { createProInvoice, createBoostInvoice } from '../payments.js';
import { sendMessage } from '../telegram.js';
import { runMaintenanceSafely } from '../maintenance.js';

export const router = new Router();
const AUTH = { auth: true };

// Больше этого одним списком не отдаём — защита от слишком тяжёлых ответов
const LIST_LIMIT = 300;
// Сколько длится бесплатный пробный буст (один раз на анкету)
const TRIAL_BOOST_DAYS = 3;

/* ================= Каталог (публичное) ================= */

router.get('/categories', async () => {
  // Новая пустая база — сначала заполняем стартовый каталог
  await seedIfEmpty();
  const [categories, subcategories] = await Promise.all([
    db.select().from(Category).orderBy(asc(Category.sortOrder)).all(),
    db.select().from(Subcategory).orderBy(asc(Subcategory.sortOrder)).all(),
  ]);
  return categories.map((c) => ({ ...c, subcategories: subcategories.filter((s) => s.categoryId === c.id) }));
});

router.get('/cities', async () => {
  await seedIfEmpty();
  return db.select().from(City).orderBy(asc(City.sortOrder)).all();
});

router.get('/prices', async () => getPrices());

// Публичный список: ?ids=1,2,3 (конкретные анкеты), ?search=текст (поиск, можно
// с cityId), ?subcategoryId=...&cityId=... (раздел каталога).
router.get('/specialists', async (req) => {
  const { subcategoryId, categoryId, cityId } = req.query;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';

  if (typeof req.query.ids === 'string') {
    const ids = req.query.ids.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 30);
    const found = ids.length ? await db.select().from(Specialist).where(and(inArray(Specialist.id, ids), PUBLISHED)).all() : [];
    const byId = new Map(found.map((s) => [s.id, s]));
    return ids.map((id) => byId.get(id)).filter(Boolean).map(toPublic);
  }

  let specialists;
  if (search) {
    specialists = await searchSpecialists({ query: search, cityId, limit: LIST_LIMIT });
  } else {
    const conditions = [PUBLISHED];
    if (subcategoryId) conditions.push(subcategoryCondition(subcategoryId));
    if (categoryId) conditions.push(eq(Specialist.categoryId, String(categoryId)));
    const city = await cityCondition(cityId);
    if (city) conditions.push(city);
    specialists = await db.select().from(Specialist).where(and(...conditions)).limit(LIST_LIMIT).all();
  }

  // Статистика для админки: что ищут и какие разделы открывают
  if (req.user && (search || subcategoryId)) {
    await db.insert(SearchLog).values({
      telegramUserId: String(req.user.id),
      kind: search ? 'text' : 'subcategory',
      query: search ? normalizeText(search) : null,
      subcategoryId: subcategoryId ? String(subcategoryId) : null,
      cityId: cityId ? String(cityId) : null,
      resultsCount: specialists.length,
      createdAt: new Date(),
    }).run().catch((e) => console.error('Не удалось записать статистику поиска', e));
  }
  return sortForDisplay(specialists.map(toPublic));
});

// Подборки для главной: «Новые в вашем городе» и «Популярное» (больше всего
// просмотров за 30 дней)
router.get('/home', async (req) => {
  const city = await cityCondition(req.query.cityId);
  const where = city ? and(PUBLISHED, city) : PUBLISHED;
  const fresh = await db.select().from(Specialist).where(where).orderBy(desc(Specialist.createdAt)).limit(10).all();
  const since = Date.now() - 30 * DAY_MS;
  const top = await db.all(sql`SELECT e."specialistId" AS id, COUNT(*) AS n
    FROM "SpecialistEvent" e
    WHERE e."type" = 'view' AND e."createdAt" >= ${since}
      AND e."specialistId" IN (SELECT "id" FROM "Specialist" WHERE ${where})
    GROUP BY 1 ORDER BY n DESC LIMIT 10`);
  const topIds = top.map((t) => Number(t.id));
  const popularRows = topIds.length ? await db.select().from(Specialist).where(inArray(Specialist.id, topIds)).all() : [];
  const byId = new Map(popularRows.map((s) => [s.id, s]));
  return {
    fresh: fresh.map(toPublic),
    popular: topIds.map((id) => byId.get(id)).filter(Boolean).map(toPublic),
  };
});

// Проверка повторов перед подачей анкеты: есть ли опубликованная анкета с таким же
// Telegram, Instagram, телефоном или сайтом
router.post('/specialists/check-duplicates', async (req) => {
  const b = req.body;
  const tg = telegramHandle(b.contactsTelegram);
  const ig = instagramHandle(b.contactsInstagram);
  const phone = phoneKey(b.contactsPhone);
  const site = websiteHost(b.contactsWebsite);

  const or_ = [];
  if (tg) or_.push(sql`instr(lower(${Specialist.contactsTelegram}), ${tg}) > 0`);
  if (ig) or_.push(sql`instr(lower(${Specialist.contactsInstagram}), ${ig}) > 0`);
  if (site) or_.push(sql`instr(lower(${Specialist.contactsWebsite}), ${site}) > 0`);
  if (phone) {
    // Последние 9 цифр — сравниваем в коде (в SQLite нет регулярных выражений)
    const phones = await db.select({ id: Specialist.id, contactsPhone: Specialist.contactsPhone }).from(Specialist)
      .where(and(PUBLISHED, isNotNull(Specialist.contactsPhone))).all();
    const ids = phones.filter((p) => phoneKey(p.contactsPhone) === phone).map((p) => p.id).slice(0, 20);
    if (ids.length) or_.push(inArray(Specialist.id, ids));
  }
  if (!or_.length) return [];

  const candidates = await db.select().from(Specialist).where(and(PUBLISHED, or(...or_))).limit(30).all();
  // Похожие нашлись — оставляем только точные совпадения
  const matches = candidates.filter((s) => (tg && telegramHandle(s.contactsTelegram) === tg)
    || (ig && instagramHandle(s.contactsInstagram) === ig)
    || (phone && phoneKey(s.contactsPhone) === phone)
    || (site && websiteHost(s.contactsWebsite) === site));
  return matches.slice(0, 5).map(toPublic);
});

router.get('/specialists/:id', async (req) => {
  const specialist = await loadPublished(parseId(req.params.id));
  if (!specialist) throw notFound('Анкета не найдена');
  return toPublic(specialist);
});

// Новая заявка (мастер добавления) — уходит на модерацию
router.post('/specialists', async (req) => {
  const data = await cleanListingInput(req.body);
  if (!hasAnyContact(data)) throw badRequest('Укажите хотя бы один способ связи');
  delete data.extraSubcategories; // дополнительные подкатегории — только для PRO, через правку
  const specialist = await createSpecialist({ ...data, telegramUserId: String(req.user.id), status: 'pending' });
  return toPublic(specialist);
}, { auth: true, limit: 'createSpecialist' });

// Фото опубликованной анкеты (данными, base64)
router.get('/specialists/:id/photo', async (req) => {
  const specialist = await loadPublished(parseId(req.params.id));
  if (!specialist || !specialist.photoFileId) throw notFound('Фото не найдено');
  return readPhoto(specialist.photoFileId);
});

/* ================= Личный кабинет ================= */

function isOwner(specialist, user) {
  return !!specialist && specialist.telegramUserId === String(user.id);
}
// Управлять анкетой может только тот, кто подтвердил, что это его анкета
function isVerifiedOwner(specialist, user) {
  return isOwner(specialist, user) && specialist.verified;
}

// Как анкета выглядит для владельца: всё публичное плюс статус проверки и т.п.
function ownView(s) {
  const pending = s.pendingChanges && typeof s.pendingChanges === 'object' ? s.pendingChanges : null;
  return {
    ...toPublic(s),
    status: s.status,
    rejectionReason: s.rejectionReason,
    editRejectionReason: s.editRejectionReason,
    pendingChanges: pending,
    hasPendingChanges: !!pending,
    extraSubcategories: s.extraSubcategories || [],
    proExpiresAt: s.proExpiresAt,
    proRecurring: s.proRecurring,
    boostedUntil: s.boostedUntil,
    trialBoostAvailable: !!s.verified && !s.trialBoostUsedAt,
  };
}

// Подтверждение владения анкетой ("это я") — по совпадению username Telegram
router.post('/me/specialists/:id/claim', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!specialist) throw notFound('Анкета не найдена');
  const myUsername = req.user.username ? String(req.user.username).toLowerCase() : null;
  if (myUsername && telegramHandle(specialist.contactsTelegram) === myUsername) {
    const updated = await saveSpecialist(specialist.id, { telegramUserId: String(req.user.id), verified: true });
    return { verified: true, specialist: ownView(updated) };
  }
  return {
    verified: false,
    message: 'Автоматическое подтверждение не сработало. Разместите код подтверждения в био Instagram или на сайте — модератор проверит вручную.',
  };
}, AUTH);

// Ручная проверка владения: человек размещает код в Instagram/на сайте, заявка
// уходит владельцу приложения, он сверяет код и назначает владельца в админке
router.post('/me/specialists/:id/claim-request', async (req) => {
  const id = parseId(req.params.id);
  const code = String(req.body.code || '');
  if (!/^KRUG-\d{4}$/.test(code) || !id) throw badRequest('Некорректная заявка');
  const specialist = await loadSpecialist(id);
  if (!specialist) throw notFound('Анкета не найдена');
  if (!SUPPORT_CHAT_ID) throw new HttpError(500, 'Проверка временно недоступна — не задан адрес получателя на сервере');
  const u = req.user;
  const where = [
    specialist.contactsInstagram && `Instagram: ${specialist.contactsInstagram}`,
    specialist.contactsWebsite && `Сайт: ${specialist.contactsWebsite}`,
    specialist.contactsTelegram && `Telegram в анкете: ${specialist.contactsTelegram}`,
  ].filter(Boolean);
  const text = [
    '🪪 Заявка на подтверждение анкеты',
    `Анкета: «${specialist.name}» — № ${toPublicId(specialist.id)}`,
    `От: ${u.username ? '@' + u.username : 'без username'} (${[u.first_name, u.last_name].filter(Boolean).join(' ') || 'без имени'})`,
    `Telegram ID заявителя: ${u.id}`,
    `Код: ${code}`,
    '',
    'Где проверить код:',
    ...(where.length ? where : ['— контактов для проверки в анкете нет']),
    '',
    specialist.verified
      ? '⚠️ У анкеты уже есть подтверждённый владелец — будьте внимательны.'
      : 'Если код на месте — откройте анкету в админке и впишите Telegram ID заявителя в поле «Telegram ID владельца».',
  ].join('\n');
  if (!(await sendMessage(SUPPORT_CHAT_ID, text))) throw new HttpError(502, 'Не удалось отправить заявку, попробуйте позже');
  return { ok: true };
}, { auth: true, limit: 'support' });

router.get('/me/specialists', async (req) => {
  const list = await db.select().from(Specialist).where(eq(Specialist.telegramUserId, String(req.user.id)))
    .orderBy(desc(Specialist.createdAt)).all();
  return list.map(ownView);
}, AUTH);

// Статистика своей анкеты — только количество, кто смотрел — не видно
router.get('/me/specialists/:id/stats', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!isVerifiedOwner(specialist, req.user)) throw forbidden('Статистика доступна только подтверждённому владельцу анкеты');
  const stats = await specialistStats(specialist.id, 30);
  // Полная статистика — с активным PRO или бустом, иначе только просмотры
  if (specialist.pro || specialist.boosted) return { ...stats, limited: false };
  return {
    limited: true,
    periodDays: stats.periodDays,
    views: stats.views,
    uniqueViewers: stats.uniqueViewers,
    daily: stats.daily.map((d) => ({ date: d.date, views: d.views })),
  };
}, AUTH);

// Правка своей анкеты:
// - опубликованная: правки копятся в pendingChanges и ждут проверки, в каталоге
//   до проверки остаётся прежняя версия;
// - ещё не опубликованная: правим саму анкету, она целиком уходит на проверку.
function editData(specialist, changes) {
  if (specialist.status === 'published' || specialist.pendingChanges) {
    return {
      pendingChanges: { ...(specialist.pendingChanges || {}), ...changes },
      status: specialist.status === 'rejected' ? 'pending' : specialist.status,
    };
  }
  return { ...changes, status: 'pending', rejectionReason: null };
}

router.put('/me/specialists/:id', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!isVerifiedOwner(specialist, req.user)) throw forbidden('Редактировать может только подтверждённый владелец анкеты');
  const changes = await cleanListingInput(req.body, { partial: true });
  if ('extraSubcategories' in changes) {
    if (!specialist.pro) throw forbidden('Дополнительные подкатегории доступны с PRO');
    changes.extraSubcategories = changes.extraSubcategories.filter((sid) => sid !== specialist.subcategoryId);
  }
  // Ничего не поменялось по сравнению с тем, что уже есть (или ждёт проверки)
  const current = { ...specialist, ...(specialist.pendingChanges || {}) };
  Object.keys(changes).forEach((key) => {
    if (JSON.stringify(current[key] ?? null) === JSON.stringify(changes[key] ?? null)) delete changes[key];
  });
  if (!Object.keys(changes).length) throw badRequest('Нет изменений для сохранения');
  if (!hasAnyContact({ ...current, ...changes })) throw badRequest('Укажите хотя бы один способ связи');
  const updated = await saveSpecialist(id, editData(specialist, changes));
  return { ok: true, specialist: ownView(updated) };
}, AUTH);

// Владелец удаляет свою анкету — сразу, без модератора
router.delete('/me/specialists/:id', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!isVerifiedOwner(specialist, req.user)) throw forbidden('Удалить может только подтверждённый владелец анкеты');
  // Подписка PRO на удалённую анкету не должна продолжать списывать звёзды
  if (specialist.proRecurring) await cancelProSubscription(specialist.id);
  await deleteSpecialist(id);
  return null;
}, AUTH);

// Новое фото владельца — уходит на проверку вместе с остальными правками
router.post('/me/specialists/:id/photo', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!isVerifiedOwner(specialist, req.user)) throw forbidden('Загружать фото может только подтверждённый владелец анкеты');
  const fileId = await uploadPhoto(req.body.data);
  const updated = await saveSpecialist(id, editData(specialist, { photoFileId: fileId }));
  return { ok: true, specialist: ownView(updated) };
}, { auth: true, limit: 'photo' });

// Фото при подаче новой анкеты: только подавшему, пока анкета ждёт первой
// проверки и не позже суток после подачи
router.post('/me/specialists/:id/submission-photo', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  const fresh = specialist && Date.now() - new Date(specialist.createdAt).getTime() < DAY_MS;
  if (!isOwner(specialist, req.user) || specialist.status !== 'pending' || !fresh) {
    throw forbidden('Фото можно добавить только к своей новой анкете до проверки');
  }
  const fileId = await uploadPhoto(req.body.data);
  await saveSpecialist(specialist.id, { photoFileId: fileId });
  return { ok: true };
}, { auth: true, limit: 'photo' });

// Бесплатный пробный буст — один раз на анкету
router.post('/me/specialists/:id/trial-boost', async (req) => {
  const id = parseId(req.params.id);
  const specialist = await loadSpecialist(id);
  if (!isVerifiedOwner(specialist, req.user)) throw forbidden('Доступно только подтверждённому владельцу анкеты');
  if (specialist.status !== 'published') throw badRequest('Анкета ещё не опубликована');
  if (specialist.boosted) throw badRequest('Буст уже активен');
  const until = new Date(Date.now() + TRIAL_BOOST_DAYS * DAY_MS);
  // Условие «пробного ещё не было» прямо в запросе: два быстрых нажатия не дадут два буста
  const res = await db.update(Specialist)
    .set({ boosted: true, boostedUntil: until, trialBoostUsedAt: new Date(), boostReminderFor: null, updatedAt: new Date() })
    .where(and(eq(Specialist.id, id), isNull(Specialist.trialBoostUsedAt))).run();
  if (!res.rowsAffected) throw badRequest('Пробный буст для этой анкеты уже был');
  return { ok: true, boostedUntil: until, days: TRIAL_BOOST_DAYS };
}, AUTH);

// «Рекомендую»: один голос от одного аккаунта. Свою анкету рекомендовать нельзя.
router.post('/me/specialists/:id/recommend', async (req) => {
  const id = parseId(req.params.id);
  const userId = String(req.user.id);
  const specialist = await loadPublished(id);
  if (!specialist) throw notFound('Анкета не найдена');
  if (specialist.verified && specialist.telegramUserId === userId) throw badRequest('Свою анкету рекомендовать нельзя');
  await db.insert(Recommendation).values({ telegramUserId: userId, specialistId: id, createdAt: new Date() })
    .onConflictDoNothing({ target: [Recommendation.telegramUserId, Recommendation.specialistId] }).run();
  return { ok: true, count: await refreshRecommendCount(id) };
}, AUTH);

router.delete('/me/specialists/:id/recommend', async (req) => {
  const id = parseId(req.params.id);
  if (!id) throw notFound('Анкета не найдена');
  await db.delete(Recommendation).where(and(eq(Recommendation.telegramUserId, String(req.user.id)), eq(Recommendation.specialistId, id))).run();
  return { ok: true, count: await refreshRecommendCount(id) };
}, AUTH);

router.get('/me/recommendations', async (req) => {
  const rows = await db.select({ specialistId: Recommendation.specialistId }).from(Recommendation)
    .where(eq(Recommendation.telegramUserId, String(req.user.id))).all();
  return rows.map((r) => r.specialistId);
}, AUTH);

// Пользователь прочитал уведомление об отклонённой правке — прячем его
router.post('/me/specialists/:id/dismiss-edit-rejection', async (req) => {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!isOwner(specialist, req.user)) throw forbidden('Доступно только подтверждённому владельцу анкеты');
  const updated = await saveSpecialist(specialist.id, { editRejectionReason: null, editRejectedAt: null });
  return { ok: true, specialist: ownView(updated) };
}, AUTH);

// Избранное: добавить можно только опубликованную анкету
router.post('/me/specialists/:id/favorite', async (req) => {
  const id = parseId(req.params.id);
  if (!(await loadPublished(id))) throw notFound('Анкета не найдена');
  await db.insert(Favorite).values({ telegramUserId: String(req.user.id), specialistId: id, createdAt: new Date() })
    .onConflictDoNothing({ target: [Favorite.telegramUserId, Favorite.specialistId] }).run();
  return null;
}, AUTH);

router.delete('/me/specialists/:id/favorite', async (req) => {
  const id = parseId(req.params.id);
  if (id) {
    await db.delete(Favorite).where(and(eq(Favorite.telegramUserId, String(req.user.id)), eq(Favorite.specialistId, id))).run();
  }
  return null;
}, AUTH);

router.get('/me/favorites', async (req) => {
  const favorites = await db.select().from(Favorite).where(eq(Favorite.telegramUserId, String(req.user.id)))
    .orderBy(desc(Favorite.createdAt)).all();
  const ids = favorites.map((f) => f.specialistId);
  const rows = ids.length ? await db.select().from(Specialist).where(and(inArray(Specialist.id, ids), PUBLISHED)).all() : [];
  const byId = new Map(rows.map((s) => [s.id, s]));
  return ids.map((id) => byId.get(id)).filter(Boolean).map(toPublic);
}, AUTH);

// Обращение в поддержку — пересылаем владельцу приложения; он отвечает реплаем,
// и бот пересылает ответ пользователю (handlers/message.js)
router.post('/me/support', async (req) => {
  const { topic, message } = req.body;
  if (!topic || !message || !String(message).trim()) throw badRequest('Нужны тема и текст обращения');
  if (String(topic).length > 100 || String(message).length > 3000) throw badRequest('Слишком длинное обращение');
  if (!SUPPORT_CHAT_ID) throw new HttpError(500, 'Поддержка временно недоступна — не задан адрес получателя на сервере');
  const u = req.user;
  const from = u.username ? `@${u.username}` : `id ${u.id}`;
  const text = [
    '🆘 Обращение в поддержку КРУГ',
    `Тема: ${topic}`,
    `От: ${from} (${[u.first_name, u.last_name].filter(Boolean).join(' ') || 'без имени'})`,
    '',
    String(message).trim(),
    '',
    'Чтобы ответить — ответьте на это сообщение реплаем, ответ придёт пользователю в бот.',
  ].join('\n');
  const sent = await sendMessage(SUPPORT_CHAT_ID, text);
  if (!sent) throw new HttpError(502, 'Не удалось отправить обращение, попробуйте позже');
  await db.insert(SupportMessage).values({
    relayChatId: String(SUPPORT_CHAT_ID),
    relayMessageId: sent.message_id,
    telegramUserId: String(u.id),
    createdAt: new Date(),
  }).run();
  return { ok: true };
}, { auth: true, limit: 'support' });

// Есть ли у пользователя доступ к админке (показать пункт меню)
router.get('/me/admin', async (req) => ({ admin: isAdmin(req.user.id) }), AUTH);

/* ================= Оплата ================= */

async function ownedForPayment(req) {
  const specialist = await loadSpecialist(parseId(req.params.id));
  if (!specialist || !specialist.verified || specialist.telegramUserId !== String(req.user.id)) return null;
  return specialist;
}

router.post('/specialists/:id/purchase-pro', async (req) => {
  const specialist = await ownedForPayment(req);
  if (!specialist) throw forbidden('Купить PRO может только подтверждённый владелец анкеты');
  return createProInvoice(specialist);
}, { auth: true, limit: 'payment' });

router.post('/specialists/:id/purchase-boost', async (req) => {
  const days = Number(req.body.days); // 7 или 30
  if (![7, 30].includes(days)) throw badRequest('Некорректный срок буста');
  const specialist = await ownedForPayment(req);
  if (!specialist) throw forbidden('Купить буст может только подтверждённый владелец анкеты');
  return createBoostInvoice(specialist, days);
}, { auth: true, limit: 'payment' });

/* ================= «Поделиться» ================= */
// Картинку-карточку рисует само приложение (на сервере платформы нет библиотеки
// для рисования) и присылает сюда. Сервер загружает её в Telegram через служебный
// чат и готовит сообщение «карточка + кнопка Открыть анкету» для Telegram.shareMessage.
// Карточка используется только для этого одного сообщения этого же человека.

router.post('/specialists/:id/share-prepare', async (req) => {
  const specialist = await loadPublished(parseId(req.params.id));
  if (!specialist) throw notFound('Анкета не найдена');
  if (!FILE_RELAY_CHAT_ID) throw new HttpError(500, 'Карточки временно недоступны — не задан служебный чат');
  const { bytes, type } = decodeImage(req.body.image, { maxBytes: 3 * 1024 * 1024 });
  if (type !== 'image/jpeg') throw badRequest('Карточка должна быть JPG');
  const city = specialist.cityId ? await db.select().from(City).where(eq(City.id, specialist.cityId)).get() : null;
  try {
    const msg = await api.sendPhoto({
      chat_id: FILE_RELAY_CHAT_ID,
      photo: new InputFile(bytes, 'card.jpg', { type }),
      disable_notification: true,
    });
    const biggest = [...msg.photo].sort((a, b) => b.width - a.width)[0];
    // Само сообщение в служебном чате больше не нужно — file_id остаётся рабочим
    api.deleteMessage({ chat_id: FILE_RELAY_CHAT_ID, message_id: msg.message_id }).catch(() => {});
    const caption = [`${specialist.name} — ${specialist.role}`, city ? `📍 ${city.label}` : '']
      .filter(Boolean).join('\n').slice(0, 1000);
    const prepared = await api.savePreparedInlineMessage({
      user_id: req.user.id,
      result: {
        type: 'photo',
        id: `spec_${specialist.id}_${Date.now()}`,
        photo_file_id: biggest.file_id,
        title: specialist.name,
        description: specialist.role,
        caption,
        reply_markup: { inline_keyboard: [[{ text: 'Открыть анкету', url: appLink(`spec_${specialist.id}`) }]] },
      },
      allow_user_chats: true,
      allow_bot_chats: true,
      allow_group_chats: true,
      allow_channel_chats: true,
    });
    return { id: prepared.id };
  } catch (e) {
    if (e instanceof BotApiError) {
      console.error('Поделиться: Telegram не принял карточку:', e.method, e.description);
      throw new HttpError(502, 'Telegram не принял сообщение');
    }
    throw e;
  }
}, { auth: true, limit: 'share' });

// Приложение сообщает, что карточку отправить не удалось — только пишем в журнал
router.post('/specialists/:id/share-failed', async (req) => {
  const clean = (v, max) => String(v == null ? '' : v).replace(/[^\p{L}\p{N} _.:,\-()]/gu, '').slice(0, max);
  console.warn(`Поделиться: карточка не отправилась (анкета ${clean(req.params.id, 12)}, пользователь ${req.user.id}, `
    + `${clean(req.body.platform, 20)} ${clean(req.body.version, 10)}): ${clean(req.body.reason, 200)}`);
  return null;
}, { auth: true, limit: 'share' });

/* ================= Статистика из приложения ================= */

const EVENT_TYPES = ['view', 'contact', 'share'];
const CONTACT_TYPES = ['telegram', 'phone', 'instagram', 'website', 'map'];
const VIEW_SOURCES = ['catalog', 'search', 'favorites', 'share', 'ref', 'cabinet', 'home', 'other'];
// Повтор того же действия того же человека с той же анкетой за это время не считается
const REPEAT_WINDOW_MS = { view: 30 * 60 * 1000, contact: 30 * 60 * 1000, share: 10 * 60 * 1000 };
// Пользователь «только что пришёл», если первая запись о нём не старше этого
const NEW_USER_WINDOW_MS = 10 * 60 * 1000;

// Приложение открыто. Источник — из подписанного Telegram параметра запуска.
router.post('/track/open', async (req) => {
  const userId = String(req.user.id);
  const startParam = String(req.startParam || '');
  const platform = /^[a-z_]{1,20}$/.test(String(req.body.platform || '')) ? req.body.platform : null;

  let source = 'direct';
  let referralLink = null;
  let specialistId = null;
  if (startParam.startsWith('r_')) {
    referralLink = await db.select().from(ReferralLink).where(eq(ReferralLink.code, startParam.slice(2))).get();
    if (referralLink) source = 'ref';
  } else if (startParam.startsWith('spec_')) {
    const id = parseId(startParam.slice(5));
    if (id) { source = 'share'; specialistId = id; }
  }

  // Откуда человек пришёл впервые — записывается ровно один раз
  const attributed = await db.update(TelegramUser)
    .set({ firstSource: source, referralLinkId: referralLink ? referralLink.id : null })
    .where(and(eq(TelegramUser.id, userId), isNull(TelegramUser.firstSource),
      sql`${TelegramUser.firstSeenAt} >= ${Date.now() - NEW_USER_WINDOW_MS}`))
    .run();
  const isNewUser = req.isNewUser || attributed.rowsAffected > 0;

  // Одно открытие = одна пара (пользователь, время запуска): перезагрузка не считается
  await db.insert(AppOpen).values({
    telegramUserId: userId,
    source,
    referralLinkId: referralLink ? referralLink.id : null,
    specialistId,
    isNewUser,
    platform,
    authDate: req.authDate,
    createdAt: new Date(),
  }).onConflictDoNothing({ target: [AppOpen.telegramUserId, AppOpen.authDate] }).run();

  // Рекламная ссылка может вести сразу на конкретную анкету
  let openSpecialistId = null;
  if (referralLink && referralLink.targetSpecialistId) {
    const target = await loadPublished(referralLink.targetSpecialistId);
    if (target) openSpecialistId = target.id;
  }

  return { ok: true, openSpecialistId };
}, { auth: true, limit: 'track' });

// Фоновые задачи (снять истёкший PRO, напоминания, бэкап…). Расписания на
// платформе нет, поэтому приложение само «толкает» их через несколько секунд
// после открытия — отдельным вызовом, чтобы не задерживать показ каталога.
router.post('/maintenance/tick', async () => {
  const result = await runMaintenanceSafely();
  return { ok: true, task: result ? result.task : null };
}, { auth: true, limit: 'track' });

// Действие с анкетой: просмотр, нажатие на контакт, «поделиться»
router.post('/track/event', async (req) => {
  const { type } = req.body;
  const specialistId = parseId(req.body.specialistId);
  if (!EVENT_TYPES.includes(type) || !specialistId) throw badRequest('Некорректное событие');
  const detail = type === 'contact' ? req.body.detail : null;
  if (type === 'contact' && !CONTACT_TYPES.includes(detail)) throw badRequest('Некорректный тип контакта');
  const source = type === 'view' && VIEW_SOURCES.includes(req.body.source) ? req.body.source : null;

  const userId = String(req.user.id);
  const specialist = await loadSpecialist(specialistId);
  // Считаем только опубликованные и не считаем, когда владелец смотрит сам себя
  if (!specialist || specialist.status !== 'published' || specialist.telegramUserId === userId) {
    return { ok: true, counted: false };
  }
  const recent = await db.select({ id: SpecialistEvent.id }).from(SpecialistEvent).where(and(
    eq(SpecialistEvent.specialistId, specialistId),
    eq(SpecialistEvent.telegramUserId, userId),
    eq(SpecialistEvent.type, type),
    ...(detail ? [eq(SpecialistEvent.detail, detail)] : []),
    sql`${SpecialistEvent.createdAt} >= ${Date.now() - REPEAT_WINDOW_MS[type]}`,
  )).get();
  if (recent) return { ok: true, counted: false };
  await db.insert(SpecialistEvent).values({ specialistId, telegramUserId: userId, type, detail, source, createdAt: new Date() }).run();
  return { ok: true, counted: true };
}, { auth: true, limit: 'track' });
