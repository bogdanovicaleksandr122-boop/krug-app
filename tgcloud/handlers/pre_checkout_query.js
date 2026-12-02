// Telegram перед списанием звёзд спрашивает «можно?» и ждёт ответа 10 секунд.
// Проверяем, что анкета существует и платит её подтверждённый владелец.
import { api } from 'sdk';
import { checkPreCheckout } from '../lib/payments.js';

export default async function (query) {
  let problem = null;
  try {
    problem = await checkPreCheckout(query);
  } catch (e) {
    // База не ответила — платёж не блокируем, проверим при зачислении
    console.error('Не удалось проверить платёж перед списанием', e);
  }
  await api.answerPreCheckoutQuery(problem
    ? { pre_checkout_query_id: query.id, ok: false, error_message: problem }
    : { pre_checkout_query_id: query.id, ok: true });
}
