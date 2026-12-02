// Запуск функций проекта так, как это делает платформа: endpoints/<name>.js с
// проверенными данными Telegram и handlers/<type>.js с данными обновления.
// Тестовые «секреты» подключаются, если запуск с KRUG_TEST_PRIVATE=1 (см. package.json)
import * as schema from '../tgcloud/schema.js';
import { migrate } from './migrate.mjs';
import { EndpointError } from './sdk/errors.mjs';

export { apiCalls, apiFailures } from './sdk/api.mjs';
export { schema };
export async function setupDb() { await migrate(schema); }

const endpoints = {};
const handlers = {};

export function initDataFor(user, extra = {}) {
  return { user, auth_date: Math.floor(Date.now() / 1000), hash: 'x', ...extra };
}

// Вызов endpoint: успешный результат — как его увидит приложение (через JSON),
// ошибка — { error, parameters } как у Telegram.WebApp.Serverless.call
export async function call(name, input, initData) {
  endpoints[name] = endpoints[name] || (await import(`../tgcloud/endpoints/${name}.js`)).default;
  try {
    const result = await endpoints[name](input, { initData });
    return { ok: true, result: JSON.parse(JSON.stringify(result === undefined ? null : result)) };
  } catch (e) {
    if (e instanceof EndpointError) return { ok: false, error: e.description, parameters: e.parameters, type: 'ENDPOINT_ERROR' };
    return { ok: false, error: 'INTERNAL', internal: e, type: 'INTERNAL' };
  }
}

export async function runHandler(type, payload) {
  handlers[type] = handlers[type] || (await import(`../tgcloud/handlers/${type}.js`)).default;
  return handlers[type](payload, { update: { update_id: 1, [type]: payload } });
}
