// Личные настройки, которые не хранятся в открытом репозитории.
// Здесь — пустые значения. При выкладке (npm run deploy) этот файл заменяется
// значениями из переменных окружения (см. dev/deploy.mjs):
//   ADMIN_TELEGRAM_IDS, TELEGRAM_FILE_RELAY_CHAT_ID, SUPPORT_CHAT_ID, BACKUP_CHAT_ID.
// С пустыми значениями админка закрыта для всех, а загрузка фото и поддержка
// сообщают, что не настроены, — безопасное поведение по умолчанию.
export default {
  adminTelegramIds: '',
  fileRelayChatId: '',
  supportChatId: '',
  backupChatId: '',
  appUrl: '',
};
