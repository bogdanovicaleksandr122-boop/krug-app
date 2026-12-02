// Личные настройки, которые не хранятся в открытом репозитории.
// Здесь — пустые значения. При деплое через GitHub Actions этот файл заменяется
// значениями из секретов репозитория (см. .github/workflows/deploy.yml):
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
