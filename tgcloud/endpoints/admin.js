// Функция для страницы админки (admin.html). Пускает только аккаунты из списка
// ADMIN_TELEGRAM_IDS (см. lib/config.js). Подпись данных Telegram проверяет платформа.
import { EndpointError } from 'sdk';
import { dispatch } from '../lib/router.js';
import { router } from '../lib/routes/admin.js';
import { requireFreshUser } from '../lib/access.js';
import { isAdmin } from '../lib/config.js';

export default async function (input, ctx) {
  // Сначала — кто это. Чужим не сообщаем даже, какие адреса существуют.
  const initData = (ctx && ctx.initData) || {};
  try {
    requireFreshUser({ user: initData.user, authDate: Number(initData.auth_date) || null });
  } catch (e) {
    throw new EndpointError(e.message, { status: e.status });
  }
  if (!isAdmin(initData.user.id)) {
    // Свой же ID показываем — чтобы владелец мог добавить его в список
    throw new EndpointError('У этого Telegram-аккаунта нет доступа к админке', { status: 403, telegramId: String(initData.user.id) });
  }
  return dispatch(router, input, ctx, null, { prefix: '/api/admin' });
}
