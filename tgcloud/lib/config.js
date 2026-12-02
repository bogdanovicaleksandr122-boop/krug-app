// Настройки приложения в одном месте.
import PRIVATE from './private.js';

export const BOT_USERNAME = 'krugspace_bot';
export const MINI_APP_NAME = 'app';
// Адрес мини-приложения на хостинге Telegram (https://app<id>.tgcloud.ai) —
// нужен для кнопки «Открыть админку». Подставляется при деплое.
export const APP_URL = String(PRIVATE.appUrl || '').replace(/\/+$/, '');

// Кто может открывать админку: Telegram ID через запятую
export function adminIds() {
  return new Set(String(PRIVATE.adminTelegramIds || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s)));
}
export function isAdmin(userId) {
  return userId != null && adminIds().has(String(userId));
}

// Служебный чат владельца, через который фото загружаются в Telegram (до
// одобрения фото видит только владелец приложения).
export const FILE_RELAY_CHAT_ID = String(PRIVATE.fileRelayChatId || '').trim() || null;
// Куда приходят обращения в поддержку и заявки на подтверждение анкет
export const SUPPORT_CHAT_ID = String(PRIVATE.supportChatId || '').trim() || FILE_RELAY_CHAT_ID;
// Куда отправляются бэкапы базы
export const BACKUP_CHAT_ID = String(PRIVATE.backupChatId || '').trim() || FILE_RELAY_CHAT_ID;

export function appLink(startParam) {
  const base = `https://t.me/${BOT_USERNAME}/${MINI_APP_NAME}`;
  return startParam ? `${base}?startapp=${startParam}` : base;
}
