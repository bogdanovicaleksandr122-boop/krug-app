// Оплата PRO и буста звёздами Telegram.
// - createProInvoice / createBoostInvoice — ссылки на оплату для приложения;
// - checkPreCheckout — проверка перед списанием (handlers/pre_checkout_query.js);
// - handleSuccessfulPayment — зачисление (handlers/message.js).
import { db, api, BotApiError } from 'sdk';
import { eq } from 'sdk/db';
import { Payment } from '../schema.js';
import { loadSpecialist, saveSpecialist } from './specialists.js';
import { getPrices } from './prices.js';
import { cancelByCharge } from './subscriptions.js';
import { sendMessage } from './telegram.js';
import { HttpError, DAY_MS, formatDate } from './util.js';

// Подписка Telegram Stars всегда на 30 дней
const SUBSCRIPTION_PERIOD_SECONDS = 30 * 24 * 60 * 60;

function isActive(until) {
  return !!until && new Date(until).getTime() > Date.now();
}

async function invoice(params) {
  try {
    return await api.createInvoiceLink(params);
  } catch (e) {
    if (e instanceof BotApiError) return null;
    throw e;
  }
}

// Ответ в том же виде, что и раньше ({ok, result} от Bot API) — приложение не менялось
function invoiceResponse(link) {
  if (!link) throw new HttpError(502, 'Telegram не создал счёт, попробуйте позже');
  return { ok: true, result: link };
}

// PRO оформляется подпиской: Telegram сам продлевает его каждые 30 дней. Если
// подписка не создалась — разовая оплата на месяц. Пока действует разовый PRO —
// разовое продление ещё на месяц от конца срока.
export async function createProInvoice(specialist) {
  if (specialist.pro && specialist.proRecurring && isActive(specialist.proExpiresAt)) {
    throw new HttpError(409, `PRO уже подключён и продлевается автоматически (следующее продление — ${formatDate(specialist.proExpiresAt)})`);
  }
  const prices = await getPrices();
  const base = {
    title: 'PRO-подписка КРУГ',
    payload: `pro:${specialist.id}`,
    currency: 'XTR',
    prices: [{ label: 'PRO, 1 месяц', amount: prices.pro_price }],
  };
  if (specialist.pro && isActive(specialist.proExpiresAt)) {
    return invoiceResponse(await invoice({
      ...base,
      description: `Продление PRO для анкеты «${specialist.name}» ещё на 1 месяц (сейчас действует до ${formatDate(specialist.proExpiresAt)})`,
    }));
  }
  let link = await invoice({
    ...base,
    description: `PRO для анкеты «${specialist.name}». Продлевается каждый месяц, отменить можно в любой момент в Telegram.`,
    subscription_period: SUBSCRIPTION_PERIOD_SECONDS,
  });
  if (!link) {
    console.error('Подписка PRO не создалась, предлагаем разовую оплату');
    link = await invoice({ ...base, description: `PRO-статус для анкеты «${specialist.name}» на 1 месяц` });
  }
  return invoiceResponse(link);
}

export async function createBoostInvoice(specialist, days) {
  const prices = await getPrices();
  const price = { 7: prices.boost_price_7, 30: prices.boost_price_30 }[days];
  if (!price) throw new HttpError(400, 'Некорректный срок буста');
  return invoiceResponse(await invoice({
    title: 'Буст анкеты КРУГ',
    description: specialist.boosted && isActive(specialist.boostedUntil)
      ? `Продление буста анкеты «${specialist.name}» ещё на ${days} дней`
      : `Буст анкеты «${specialist.name}» на ${days} дней`,
    payload: `boost:${specialist.id}:${days}`,
    currency: 'XTR',
    prices: [{ label: `Буст, ${days} дней`, amount: price }],
  }));
}

// Проверка перед списанием: анкета существует, подтверждена и платит её владелец.
// Возвращает текст проблемы или null.
export async function checkPreCheckout(query) {
  const [type, rawId] = String(query.invoice_payload || '').split(':');
  const id = Number(rawId);
  if (!['pro', 'boost'].includes(type) || !Number.isInteger(id) || id <= 0) return 'Некорректный платёж';
  const specialist = await loadSpecialist(id);
  if (!specialist || !specialist.verified || specialist.telegramUserId !== String(query.from.id)) {
    return 'Анкета недоступна для оплаты — откройте приложение заново';
  }
  return null;
}

// Что включить по платежу (PRO или буст) и какое сообщение отправить
function planActivation(specialist, payment, type, rawDays, isSubscription, isRenewal) {
  if (type === 'pro') {
    // Срок не сгорает: продление считается от конца текущего PRO, если он ещё идёт
    const currentEnd = specialist.pro && isActive(specialist.proExpiresAt) ? new Date(specialist.proExpiresAt).getTime() : 0;
    let until;
    if (isSubscription) {
      until = new Date(Math.max(payment.subscription_expiration_date * 1000, currentEnd));
    } else {
      until = new Date(Math.max(Date.now(), currentEnd));
      until.setUTCMonth(until.getUTCMonth() + 1);
    }
    let text = null;
    if (!isRenewal) {
      text = isSubscription
        ? `✅ PRO для анкеты «${specialist.name}» подключён. Следующее продление — ${formatDate(until)}. Отменить подписку можно в любой момент в настройках Telegram (Мои звёзды).`
        : `✅ PRO для анкеты «${specialist.name}» действует до ${formatDate(until)}.`;
    }
    return { update: { pro: true, proExpiresAt: until, proRecurring: isSubscription, proReminderFor: null }, text };
  }
  const days = Number(rawDays) || 7;
  const from = specialist.boosted && isActive(specialist.boostedUntil) ? new Date(specialist.boostedUntil).getTime() : Date.now();
  const until = new Date(from + days * DAY_MS);
  return {
    update: { boosted: true, boostedUntil: until, boostReminderFor: null },
    text: `⚡ Буст анкеты «${specialist.name}» действует до ${formatDate(until)}.`,
  };
}

// Сохраняет оплату и включает PRO/буст. Транзакций в базе нет, поэтому порядок:
// 1) записываем платёж с отметкой applied = false (повтор того же платежа не создаст
//    вторую запись — номер платежа уникален);
// 2) включаем PRO/буст; 3) ставим applied = true.
// Если обработка прервалась между шагами, Telegram пришлёт оплату повторно,
// и мы доделаем шаги 2–3. Ошибку наверх пробрасываем — чтобы Telegram повторил.
export async function handleSuccessfulPayment(message) {
  const payment = message.successful_payment;
  const chargeId = payment.telegram_payment_charge_id;
  const userId = String(message.from.id);

  const [type, rawId, rawDays] = String(payment.invoice_payload || '').split(':');
  const id = Number(rawId);
  const specialist = Number.isInteger(id) && id > 0 ? await loadSpecialist(id) : null;
  const isSubscription = !!payment.subscription_expiration_date;
  const isRenewal = !!payment.is_recurring && !payment.is_first_recurring;

  const paymentData = {
    specialistId: specialist ? specialist.id : null,
    specialistName: specialist ? specialist.name : null,
    telegramUserId: userId,
    type: type === 'boost' ? 'boost' : 'pro',
    starsAmount: payment.total_amount,
    durationDays: type === 'boost' ? Number(rawDays) || null : null,
    telegramPaymentChargeId: chargeId,
    isSubscription,
    isRenewal,
    applied: false,
    createdAt: new Date(),
  };

  const inserted = await db.insert(Payment).values(paymentData)
    .onConflictDoNothing({ target: Payment.telegramPaymentChargeId }).returning();
  let record = inserted[0];
  if (!record) {
    record = await db.select().from(Payment).where(eq(Payment.telegramPaymentChargeId, chargeId)).get();
    if (!record || record.applied) return; // повтор уже обработанного платежа
  }
  const markApplied = () => db.update(Payment).set({ applied: true }).where(eq(Payment.id, record.id)).run();

  // Анкету удалили, пока шла оплата (или продлевается подписка удалённой анкеты) —
  // возвращаем звёзды и отменяем подписку, чтобы не списывать снова.
  if (!specialist) {
    await markApplied();
    let refunded = false;
    try {
      if (isSubscription) await cancelByCharge(userId, chargeId);
      await api.refundStarPayment({ user_id: Number(userId), telegram_payment_charge_id: chargeId });
      refunded = true;
    } catch (e) {
      console.error('Возврат звёзд не прошёл', e && e.description ? e.description : e);
    }
    await sendMessage(userId, refunded
      ? 'Анкета, за которую прошла оплата, больше не существует — звёзды возвращены.'
      : 'Анкета, за которую прошла оплата, больше не существует. Напишите в поддержку в приложении — вернём звёзды.');
    return;
  }

  const { update, text } = planActivation(specialist, payment, type, rawDays, isSubscription, isRenewal);
  await saveSpecialist(specialist.id, update);
  await markApplied();
  if (text) await sendMessage(userId, text);
}
