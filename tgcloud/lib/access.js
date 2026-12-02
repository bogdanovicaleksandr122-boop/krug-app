// Общие проверки перед вызовом: кто пишет и не устарели ли данные запуска.
import { HttpError } from './util.js';

// initData Telegram выдаёт при каждом открытии приложения. Подпись проверяет
// платформа, а мы дополнительно не принимаем данные старше суток — как и раньше:
// иначе случайно утёкшая строка запуска работала бы вечно.
const MAX_INIT_DATA_AGE_SECONDS = 24 * 60 * 60;

export function requireFreshUser(req) {
  if (!req.user || !req.user.id) throw new HttpError(401, 'Нет данных Telegram — откройте приложение из Telegram');
  if (!req.authDate || Date.now() / 1000 - req.authDate > MAX_INIT_DATA_AGE_SECONDS) {
    throw new HttpError(401, 'Сессия устарела — закройте и снова откройте приложение');
  }
}
