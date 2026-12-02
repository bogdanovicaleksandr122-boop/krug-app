// Сообщения боту: оплата, /start, /admin, ответы поддержки.
import { db } from 'sdk';
import { and, eq } from 'sdk/db';
import { SupportMessage } from '../schema.js';
import { handleSuccessfulPayment } from '../lib/payments.js';
import { sendMessage, openAppButton } from '../lib/telegram.js';
import { appLink, isAdmin, APP_URL } from '../lib/config.js';
import { runMaintenanceSafely } from '../lib/maintenance.js';

// Приветствие на /start: коротко о КРУГ и кнопка, открывающая приложение.
// Если человек пришёл по ссылке с параметром (t.me/бот?start=spec_123) —
// кнопка откроет приложение с тем же параметром.
async function sendWelcome(message) {
  const payload = String(message.text || '').split(/\s+/)[1] || '';
  const startParam = /^[A-Za-z0-9_-]{1,64}$/.test(payload) ? payload : '';
  await sendMessage(
    message.chat.id,
    'КРУГ — услуги для своих за границей.\n\nВрачи, юристы, мастера, репетиторы и другие специалисты, которые говорят на вашем языке. Выберите город и найдите нужного специалиста.',
    openAppButton('Открыть КРУГ', appLink(startParam)),
  );
}

// /admin — кнопка, открывающая админку внутри Telegram. Только для админов;
// остальным бот не отвечает (не раскрываем, что админка существует).
async function sendAdminButton(message) {
  if (!APP_URL) {
    await sendMessage(message.chat.id, 'Адрес приложения ещё не настроен (APP_URL). Попросите Claude выложить новую версию.');
    return;
  }
  await sendMessage(message.chat.id, 'Админка КРУГ', {
    reply_markup: { inline_keyboard: [[{ text: 'Открыть админку', web_app: { url: `${APP_URL}/admin.html` } }]] },
  });
}

// Ответ владельца приложения реплаем на пересланное обращение в поддержку —
// находим, чьё это обращение, и пересылаем ответ этому пользователю
async function forwardSupportReply(message) {
  const ticket = await db.select().from(SupportMessage).where(and(
    eq(SupportMessage.relayChatId, String(message.chat.id)),
    eq(SupportMessage.relayMessageId, message.reply_to_message.message_id),
  )).get();
  if (ticket) await sendMessage(ticket.telegramUserId, `💬 Ответ поддержки КРУГ:\n\n${message.text}`);
}

export default async function (message) {
  if (message.successful_payment) {
    // Ошибку здесь не глотаем: Telegram пришлёт оплату повторно, а повтор безопасен
    await handleSuccessfulPayment(message);
    return;
  }
  const isPrivate = message.chat && message.chat.type === 'private';
  const text = String(message.text || '');
  try {
    if (isPrivate && /^\/start(\s|@|$)/.test(text)) {
      await sendWelcome(message);
    } else if (isPrivate && /^\/admin(\s|@|$)/.test(text) && isAdmin(message.from && message.from.id)) {
      await sendAdminButton(message);
    } else if (message.reply_to_message && message.text) {
      await forwardSupportReply(message);
    }
  } catch (e) {
    console.error('Обработка сообщения:', e);
  }
  // Попутно — фоновые задачи
  await runMaintenanceSafely();
}
