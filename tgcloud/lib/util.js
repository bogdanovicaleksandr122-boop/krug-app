// Общие мелочи. Среда платформы — «голый» JavaScript без Node.js: нет Buffer,
// может не быть btoa/TextEncoder/таймеров, поэтому нужное написано здесь вручную.

export const DAY_MS = 24 * 60 * 60 * 1000;

// Ошибка с кодом ответа — превращается в понятное сообщение для приложения
export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || null;
  }
}
export const badRequest = (m, extra) => new HttpError(400, m, extra);
export const forbidden = (m) => new HttpError(403, m);
export const notFound = (m = 'Не найдено') => new HttpError(404, m);

export function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/* ---------- base64 и UTF-8 ---------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

export function bytesToBase64(bytes) {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += '=';
  }
  return out;
}

// Возвращает Uint8Array или null, если строка — не base64
export function base64ToBytes(str) {
  const s = String(str || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const n = (B64_INDEX.get(s[i]) << 18) | (B64_INDEX.get(s[i + 1]) << 12)
      | ((B64_INDEX.get(s[i + 2]) || 0) << 6) | (B64_INDEX.get(s[i + 3]) || 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

export function utf8Bytes(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
  const out = [];
  for (const ch of String(text)) {
    let c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

// Что за картинка по первым байтам (а не по тому, что прислал клиент)
export function imageType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/* ---------- время Болгарии (Europe/Sofia) ---------- */
// Дни и часы считаем по времени Софии, как и раньше. Правило перехода на летнее
// время в ЕС: с последнего воскресенья марта 01:00 UTC до последнего воскресенья
// октября 01:00 UTC — UTC+3, иначе UTC+2. Считаем сами, без Intl (в среде
// платформы набор часовых поясов не гарантирован).

function lastSundayUtc(year, month) {
  const last = new Date(Date.UTC(year, month + 1, 0, 1)); // последний день месяца, 01:00 UTC
  last.setUTCDate(last.getUTCDate() - last.getUTCDay());
  return last.getTime();
}
export function dstRanges(fromYear, toYear) {
  const out = [];
  for (let y = fromYear; y <= toYear; y += 1) out.push([lastSundayUtc(y, 2), lastSundayUtc(y, 9)]);
  return out;
}
export function sofiaOffsetMs(utcMs) {
  const y = new Date(utcMs).getUTCFullYear();
  const [start, end] = dstRanges(y, y)[0];
  return (utcMs >= start && utcMs < end ? 3 : 2) * 60 * 60 * 1000;
}
// { date: 'ГГГГ-ММ-ДД', hour, weekday: 0 (вс) … 6 (сб), year, month (0-11), day }
export function sofiaParts(date = new Date()) {
  const ms = new Date(date).getTime();
  const d = new Date(ms + sofiaOffsetMs(ms));
  const pad = (n) => String(n).padStart(2, '0');
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    weekday: d.getUTCDay(),
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
  };
}
// Полночь по Софии для даты 'ГГГГ-ММ-ДД' → время UTC в мс
export function sofiaMidnightUtc(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  return guess - sofiaOffsetMs(guess - 2 * 60 * 60 * 1000);
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
// «5 декабря 2026 г.» или «5 декабря»
export function formatDate(date, { year = true } = {}) {
  const p = sofiaParts(date);
  return `${p.day} ${MONTHS[p.month]}${year ? ` ${p.year} г.` : ''}`;
}
// «05.12.2026, 14:03»
export function formatDateTime(date) {
  const p = sofiaParts(date);
  const ms = new Date(date).getTime();
  const local = new Date(ms + sofiaOffsetMs(ms));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(p.day)}.${pad(p.month + 1)}.${p.year}, ${pad(p.hour)}:${pad(local.getUTCMinutes())}`;
}

// 1 просмотр, 2 просмотра, 5 просмотров
export function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

// Транслитерация кириллицы — только чтобы получить читаемый технический id
const CYRILLIC_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: '', ю: 'yu', я: 'ya',
};
export function slugify(text) {
  const lower = String(text || '').toLowerCase();
  let out = '';
  for (const ch of lower) out += CYRILLIC_MAP[ch] !== undefined ? CYRILLIC_MAP[ch] : ch;
  out = out.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return out || 'item';
}

// Публичный номер анкеты = id + 100000000000 («№100000000042»)
const PUBLIC_OFFSET = 100000000000;
export function toPublicId(id) {
  return String(PUBLIC_OFFSET + Number(id));
}
export function fromPublicId(value) {
  const n = Number(String(value).trim());
  if (!Number.isInteger(n)) return null;
  const id = n - PUBLIC_OFFSET;
  return id > 0 ? id : null;
}
