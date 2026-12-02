// Маленький «маршрутизатор»: приложение по-прежнему обращается к серверу как
// к обычному API ('GET /api/specialists/5'), но всё идёт через одну функцию
// платформы (endpoints/app.js или endpoints/admin.js). Так код приложения почти
// не поменялся при переезде с Railway.
import { EndpointError } from 'sdk';
import { HttpError } from './util.js';

export class Router {
  constructor() {
    this.routes = [];
  }
  add(method, pattern, handler, opts = {}) {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
    this.routes.push({ method, re, names, handler, opts });
  }
  get(p, h, o) { this.add('GET', p, h, o); }
  post(p, h, o) { this.add('POST', p, h, o); }
  put(p, h, o) { this.add('PUT', p, h, o); }
  delete(p, h, o) { this.add('DELETE', p, h, o); }
  match(method, path) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      const params = {};
      r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return null;
  }
}

// Разбор строки запроса без URLSearchParams (его может не быть в среде платформы)
export function parseQuery(qs) {
  const out = {};
  for (const part of String(qs || '').split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
    const k = decode(i < 0 ? part : part.slice(0, i));
    if (!(k in out)) out[k] = decode(i < 0 ? '' : part.slice(i + 1));
  }
  return out;
}

const METHODS = ['GET', 'POST', 'PUT', 'DELETE'];

// Разбирает вызов {method, path, body} и запускает нужный обработчик.
// prepare(req, route) — общие проверки (вход, права) перед обработчиком.
export async function dispatch(router, input, ctx, prepare, { prefix = '/api' } = {}) {
  const method = String((input && input.method) || 'GET').toUpperCase();
  const fullPath = String((input && input.path) || '');
  if (!METHODS.includes(method) || !fullPath.startsWith('/') || fullPath.length > 2000) {
    throw new EndpointError('Некорректный запрос', { status: 400 });
  }
  const q = fullPath.indexOf('?');
  const rawPath = q < 0 ? fullPath : fullPath.slice(0, q);
  const path = (rawPath.startsWith(prefix + '/') ? rawPath.slice(prefix.length) : rawPath) || '/';
  const query = parseQuery(q < 0 ? '' : fullPath.slice(q + 1));
  const found = router.match(method, path);
  if (!found) throw new EndpointError('Не найдено', { status: 404 });

  const initData = (ctx && ctx.initData) || {};
  const body = input && input.body && typeof input.body === 'object' && !Array.isArray(input.body) ? input.body : {};
  const req = {
    method, path, params: found.params, query, body,
    initData,
    user: initData.user || null,
    startParam: initData.start_param || null,
    authDate: Number(initData.auth_date) || null,
  };
  try {
    if (prepare) await prepare(req, found.route);
    const result = await found.route.handler(req);
    return result === undefined ? null : result;
  } catch (e) {
    if (e instanceof HttpError) {
      throw new EndpointError(e.message, { status: e.status, ...(e.extra || {}) });
    }
    if (e instanceof EndpointError) throw e;
    console.error(`${method} ${path}:`, e);
    throw e; // платформа ответит «внутренняя ошибка», подробности — только в логах
  }
}
