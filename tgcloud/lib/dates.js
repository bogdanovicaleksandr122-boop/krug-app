// Условия «дата не раньше / позже …» для запросов к базе.
// Платформа не принимает Date в условиях отбора (gte/gt/lt… с датой падают с
// «unsupported value type: object»), хотя сохраняет и читает даты нормально.
// Поэтому сравниваем числом: даты в базе — миллисекунды.
import { sql } from 'sdk/db';

const ms = (d) => (d instanceof Date ? d.getTime() : Number(d));
export const atOrAfter = (col, d) => sql`${col} >= ${ms(d)}`;
export const after = (col, d) => sql`${col} > ${ms(d)}`;
export const atOrBefore = (col, d) => sql`${col} <= ${ms(d)}`;
