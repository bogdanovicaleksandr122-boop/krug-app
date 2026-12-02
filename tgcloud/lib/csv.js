// Разбор и сборка CSV (таблицы для Excel/Google Таблиц) — без сторонних библиотек.

// Текст CSV → массив объектов по заголовкам первой строки. Понимает кавычки,
// запятые и переносы строк внутри кавычек, BOM в начале файла.
export function parseCsv(text) {
  const s = String(text || '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (quoted) throw new Error('незакрытые кавычки');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((v) => v.trim() !== ''));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

// Значение ячейки. Не даём Excel принять текст из анкеты за формулу; телефоны
// вида "+359 88 ..." и ники "@name" не трогаем. «Импорт CSV» этот апостроф снимает.
export function csvCell(value) {
  let s = value == null ? '' : String(value);
  const isSafe = /^[+\-][\d\s()\-+]*$/.test(s) || /^@[\w.]+$/.test(s);
  if (/^[=+\-@\t\r]/.test(s) && !isSafe) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
