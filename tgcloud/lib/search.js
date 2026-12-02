// Общий поиск анкет — один и тот же в приложении (строка поиска) и в поиске
// через "@krugspace_bot запрос" в любом чате. Ищет по имени, специализации,
// описанию, услугам, названиям категорий, подкатегорий и городов, понимает
// разные окончания слов ("бухгалтера", "Варне").
import { db } from 'sdk';
import { and, or, desc, sql } from 'sdk/db';
import { Specialist } from '../schema.js';
import { PUBLISHED, cityCondition, normalizeText } from './specialists.js';

// Порядок результатов: буст → PRO → чаще рекомендуемые → подтверждённые → новые
export const SEARCH_ORDER = [
  desc(Specialist.boosted), desc(Specialist.pro), desc(Specialist.recommendCount),
  desc(Specialist.verified), desc(Specialist.id),
];

// Грубое "отрезание окончаний": "бухгалтера", "Варне" → "бухгалт", "Варн"
function stem(word) {
  if (word.length >= 6) return word.slice(0, -2);
  if (word.length === 5) return word.slice(0, -1);
  return word;
}

export function searchWords(query) {
  return normalizeText(query)
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 5)
    .map(stem);
}

// Текст для поиска хранится в анкете уже маленькими буквами (см. specialists.js),
// поэтому достаточно поиска подстроки (instr) — без проблем с регистром кириллицы.
function wordCondition(word) {
  return or(
    sql`instr(${Specialist.searchText}, ${word}) > 0`,
    sql`(${Specialist.pro} = 1 AND instr(${Specialist.extraSearchText}, ${word}) > 0)`,
  );
}

export async function searchSpecialists({ query, cityId = null, offset = 0, limit = 50 }) {
  const words = searchWords(query);
  if (!words.length) return [];
  const conditions = [PUBLISHED, ...words.map(wordCondition)];
  const city = await cityCondition(cityId);
  if (city) conditions.push(city);
  return db.select().from(Specialist).where(and(...conditions))
    .orderBy(...SEARCH_ORDER).limit(limit).offset(offset).all();
}
