// Выкладка КРУГ на Telegram Serverless одной командой: npm run deploy
// 1) проверки (npm test); 2) личные настройки из переменных окружения записываются
// во временный tgcloud/lib/private.js; 3) tgcloud fetch + push (код и папка app/);
// 4) tgcloud migrate --safe (только безопасные изменения базы); 5) webhook sync;
// 6) private.js возвращается к пустому виду, чтобы настройки не попали в git.
//
// Нужные переменные окружения (задаются в настройках облачной среды Claude):
//   TGCLOUD_TOKEN               — app<id>:<секрет>. Настоящий секрет подставляет
//                                 прокси среды, в переменной достаточно app<id>:x
//   ADMIN_TELEGRAM_IDS          — Telegram ID админов через запятую
//   TELEGRAM_FILE_RELAY_CHAT_ID — служебный чат (фото, бэкапы, поддержка)
//   SUPPORT_CHAT_ID, BACKUP_CHAT_ID — необязательно
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const run = (cmd, args, extraEnv = {}) => {
  console.log(`\n▶ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
};
// Node сам по себе не ходит через прокси среды — включаем
const net = { NODE_USE_ENV_PROXY: '1' };
const skipTests = process.argv.includes('--skip-tests');

if (!skipTests) run('npm', ['test']);
run('node', ['dev/write-private.mjs']);
try {
  run('npx', ['tgcloud', 'fetch'], net);
  run('npx', ['tgcloud', 'push'], net);
  run('npx', ['tgcloud', 'migrate', '--safe'], net);
  run('npx', ['tgcloud', 'webhook', 'sync'], net);
} finally {
  run('git', ['checkout', '--', 'tgcloud/lib/private.js']);
}
console.log('\nГотово: новая версия выложена.');
