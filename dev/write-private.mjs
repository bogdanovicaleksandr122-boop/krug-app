// Записывает tgcloud/lib/private.js из переменных окружения перед деплоем (dev/deploy.mjs).
// Файл с настоящими значениями существует только во время деплоя и в репозиторий
// не попадает. Адрес приложения берётся из публичной части токена (app<id>).
import fs from 'node:fs';

const env = (name) => String(process.env[name] || '').trim();
const appId = env('TGCLOUD_TOKEN').split(':')[0];
if (!/^app\d+$/.test(appId)) {
  console.error('TGCLOUD_TOKEN должен выглядеть как app<число>:<секрет>');
  process.exit(1);
}
const ids = env('ADMIN_TELEGRAM_IDS');
if (!/^\d+(\s*,\s*\d+)*$/.test(ids)) {
  console.error('ADMIN_TELEGRAM_IDS: укажите Telegram ID цифрами через запятую');
  process.exit(1);
}
const chat = (name) => {
  const v = env(name);
  if (v && !/^-?\d+$/.test(v)) {
    console.error(`${name}: должен быть числом (ID чата)`);
    process.exit(1);
  }
  return v;
};
const data = {
  adminTelegramIds: ids,
  fileRelayChatId: chat('TELEGRAM_FILE_RELAY_CHAT_ID'),
  supportChatId: chat('SUPPORT_CHAT_ID'),
  backupChatId: chat('BACKUP_CHAT_ID'),
  appUrl: `https://${appId}.tgcloud.ai`,
};
if (!data.fileRelayChatId) console.warn('Внимание: TELEGRAM_FILE_RELAY_CHAT_ID не задан — фото, бэкапы и поддержка работать не будут.');
fs.writeFileSync(new URL('../tgcloud/lib/private.js', import.meta.url),
  `// Создано при деплое (dev/deploy.mjs). Не коммитить.\nexport default ${JSON.stringify(data, null, 2)};\n`);
console.log(`Настройки записаны. Адрес приложения: ${data.appUrl}`);
