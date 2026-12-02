// Отправка сообщений ботом. Ошибку отправки (человек заблокировал бота и т.п.)
// не роняем наверх — возвращаем false и пишем в лог.
import { api } from 'sdk';

export async function sendMessage(chatId, text, extra) {
  try {
    return await api.sendMessage({ chat_id: chatId, text, ...(extra || {}) });
  } catch (e) {
    console.warn('sendMessage не отправлено:', chatId, e && e.description ? e.description : String(e));
    return null;
  }
}

// Кнопка под сообщением, открывающая мини-приложение по ссылке
export function openAppButton(text, url) {
  return { reply_markup: { inline_keyboard: [[{ text, url }]] } };
}
