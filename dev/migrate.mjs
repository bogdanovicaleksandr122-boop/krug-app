// Создаёт таблицы локальной базы по tgcloud/schema.js — замена `tgcloud migrate`
// для проверок на компьютере.
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { is, SQL } from 'drizzle-orm';
import { client } from './sdk/db.mjs';

function literal(col, value) {
  if (is(value, SQL)) throw new Error(`SQL default not supported in local migrate: ${col.name}`);
  const v = col.mapToDriverValue ? col.mapToDriverValue(value) : value;
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

export async function migrate(schema) {
  for (const t of Object.values(schema)) {
    if (!is(t, SQLiteTable)) continue;
    const cfg = getTableConfig(t);
    const cols = cfg.columns.map((c) => {
      let s = `"${c.name}" ${c.getSQLType()}`;
      if (c.primary) s += ' PRIMARY KEY' + (c.autoIncrement ? ' AUTOINCREMENT' : '');
      if (c.notNull && !c.primary) s += ' NOT NULL';
      if (c.isUnique) s += ' UNIQUE';
      if (c.hasDefault && c.default !== undefined) s += ' DEFAULT ' + literal(c, c.default);
      return s;
    });
    for (const pk of cfg.primaryKeys) cols.push(`PRIMARY KEY (${pk.columns.map((c) => `"${c.name}"`).join(', ')})`);
    await client.execute(`CREATE TABLE IF NOT EXISTS "${cfg.name}" (${cols.join(', ')})`);
    for (const idx of cfg.indexes) {
      const c = idx.config;
      const cols2 = c.columns.map((x) => `"${x.name}"`).join(', ');
      const where = c.where ? ` WHERE ${c.where}` : '';
      await client.execute(`CREATE ${c.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${c.name}" ON "${cfg.name}" (${cols2})${where}`);
    }
  }
}
