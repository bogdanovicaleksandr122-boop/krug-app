// Локальная замена 'sdk/db': та же библиотека Drizzle, на которую похож SDK платформы,
// поверх SQLite в памяти (или в файле, если задана переменная KRUG_DB).
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import {
  sqliteTable, integer, text, real, blob, numeric, index, uniqueIndex, primaryKey, unique, check,
} from 'drizzle-orm/sqlite-core';
import {
  sql as dSql, eq as dEq, ne as dNe, gt as dGt, gte as dGte, lt as dLt, lte as dLte, like, notLike, isNull, isNotNull, and, or, not,
  between as dBetween, notBetween, inArray, notInArray, count, sum, avg, min, max, asc, desc,
} from 'drizzle-orm';

// Как на настоящей платформе (проверено): в условиях отбора и параметрах sql`…`
// дата (Date) не принимается — «db: unsupported value type: object».
function noDate(v) {
  if (v instanceof Date) throw new TypeError('db: unsupported value type: object');
  return v;
}
const cmp = (fn) => (a, b, ...rest) => fn(a, noDate(b), ...rest.map(noDate));
const eq = cmp(dEq); const ne = cmp(dNe); const gt = cmp(dGt); const gte = cmp(dGte);
const lt = cmp(dLt); const lte = cmp(dLte); const between = cmp(dBetween);
function sql(strings, ...values) { values.forEach(noDate); return dSql(strings, ...values); }
Object.assign(sql, { raw: dSql.raw, empty: dSql.empty, join: dSql.join, identifier: dSql.identifier, placeholder: dSql.placeholder, param: dSql.param });

export const client = createClient({ url: process.env.KRUG_DB ? 'file:' + process.env.KRUG_DB : ':memory:' });
const base = drizzle(client);

function toSql(query, params) {
  if (typeof query === 'string') return { sql: query, args: params || {} };
  return null;
}
function runResult(rs) {
  return { rowsAffected: rs.rowsAffected, lastInsertRowid: Number(rs.lastInsertRowid || 0), rows: rs.rows ? rs.rows.map((r) => ({ ...r })) : [] };
}

const db = {
  select: (...a) => base.select(...a),
  insert: (t) => base.insert(t),
  update: (t) => base.update(t),
  delete: (t) => base.delete(t),
  $count: (t, w) => base.$count(t, w),
  async run(query, params) {
    const raw = toSql(query, params);
    return runResult(raw ? await client.execute(raw) : await base.run(query));
  },
  async all(query, params) {
    const raw = toSql(query, params);
    if (raw) return (await client.execute(raw)).rows.map((r) => ({ ...r }));
    return base.all(query);
  },
  async get(query, params) {
    const rows = await db.all(query, params);
    return rows[0] ?? null;
  },
  async values(query, params) {
    const raw = toSql(query, params);
    if (raw) return (await client.execute(raw)).rows.map((r) => [...r]);
    return base.values(query);
  },
};

export const table = sqliteTable;
export const boolean = (name, opts = {}) => integer(name, { ...opts, mode: 'boolean' });
export const json = (name, opts = {}) => text(name, { ...opts, mode: 'json' });
export const float = real;
export {
  integer, text, real, blob, numeric, index, uniqueIndex, primaryKey, unique, check,
  sql, eq, ne, gt, gte, lt, lte, like, notLike, isNull, isNotNull, and, or, not,
  between, notBetween, inArray, notInArray, count, sum, avg, min, max, asc, desc,
};
export { db };
export default db;
