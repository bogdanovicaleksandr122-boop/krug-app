// Поиск анкет из строки ввода любого чата: "@krugspace_bot бухгалтер Варна".
// Отвечаем списком анкет; выбранная уходит в чат текстом с кнопкой «Открыть анкету».
// (Раньше это были картинки-карточки по ссылке на сервер Railway; на платформе
// Telegram нет публичных ссылок на картинки, поэтому здесь текстовые карточки.)
import { db, api } from 'sdk';
import { and, eq, desc, inArray } from 'sdk/db';
import { Specialist, Favorite, City } from '../schema.js';
import { searchSpecialists, SEARCH_ORDER } from '../lib/search.js';
import { PUBLISHED } from '../lib/specialists.js';
import { appLink } from '../lib/config.js';

const PAGE_SIZE = 20;

// Пустой запрос: свои анкеты пользователя, потом избранное; если ничего нет — новые
async function personalSpecialists(userId) {
  const own = await db.select().from(Specialist).where(and(PUBLISHED, eq(Specialist.telegramUserId, userId)))
    .orderBy(desc(Specialist.id)).limit(PAGE_SIZE).all();
  const favs = await db.select().from(Favorite).where(eq(Favorite.telegramUserId, userId))
    .orderBy(desc(Favorite.createdAt)).limit(PAGE_SIZE).all();
  const favRows = favs.length ? await db.select().from(Specialist)
    .where(and(PUBLISHED, inArray(Specialist.id, favs.map((f) => f.specialistId)))).all() : [];
  const seen = new Set(own.map((s) => s.id));
  const byId = new Map(favRows.map((s) => [s.id, s]));
  const list = [...own, ...favs.map((f) => byId.get(f.specialistId)).filter((s) => s && !seen.has(s.id))].slice(0, PAGE_SIZE);
  if (list.length) return list;
  return db.select().from(Specialist).where(PUBLISHED).orderBy(...SEARCH_ORDER).limit(PAGE_SIZE).all();
}

function articleFor(s, cityLabel) {
  const head = `${s.name} — ${s.role}`;
  const lines = [head, cityLabel ? `📍 ${cityLabel}` : '', s.verified ? '✔️ Подтверждённая анкета' : '']
    .filter(Boolean).join('\n');
  return {
    type: 'article',
    id: `s${s.id}`,
    title: s.name,
    description: [s.role, cityLabel].filter(Boolean).join(' · '),
    input_message_content: { message_text: `${lines}\n\nКРУГ — справочник услуг своих за границей`.slice(0, 4000) },
    reply_markup: { inline_keyboard: [[{ text: 'Открыть анкету', url: appLink(`spec_${s.id}`) }]] },
  };
}

// Ничего не нашлось — даём отправить в чат просьбу о помощи со ссылкой на каталог
function notFoundResult(query) {
  return {
    type: 'article',
    id: 'not_found',
    title: `По запросу «${query}» пока никого нет`,
    description: 'Нажмите, чтобы спросить в чате и отправить ссылку на КРУГ',
    input_message_content: {
      message_text: `Ищу: ${query}. Кто-нибудь знает хорошего специалиста?\n\nА ещё можно посмотреть в КРУГ — справочнике услуг своих за границей 👇`,
    },
    reply_markup: { inline_keyboard: [[{ text: 'Открыть КРУГ', url: appLink() }]] },
  };
}

export default async function (inlineQuery) {
  const query = String(inlineQuery.query || '').trim().slice(0, 64);
  const offset = Math.max(0, Number(inlineQuery.offset) || 0);
  const userId = String(inlineQuery.from.id);

  let specialists;
  let nextOffset = '';
  if (!query) {
    specialists = offset ? [] : await personalSpecialists(userId);
  } else {
    specialists = await searchSpecialists({ query, offset, limit: PAGE_SIZE });
    if (specialists.length === PAGE_SIZE) nextOffset = String(offset + PAGE_SIZE);
  }
  const cities = await db.select().from(City).all();
  const cityLabel = new Map(cities.map((c) => [c.id, c.label]));
  let results = specialists.map((s) => articleFor(s, cityLabel.get(s.cityId)));
  if (!results.length && query && !offset) results = [notFoundResult(query)];

  await api.answerInlineQuery({
    inline_query_id: inlineQuery.id,
    results,
    next_offset: nextOffset,
    // Пустой запрос показывает личное — его нельзя кэшировать для всех
    is_personal: !query,
    cache_time: query ? 60 : 10,
  });
}
