// Фото анкет хранятся в самом Telegram (в базе — только file_id).
// Загрузка: байты от пользователя → отправляем фото в служебный чат владельца →
// Telegram возвращает file_id. Фото уходит именно в служебный чат, а не в чат
// пользователя: иначе, загрузив недопустимое фото, можно было бы пожаловаться
// на «сообщение от бота» и добиться блокировки бота.
// Показ: платформа не отдаёт картинки по ссылке, поэтому фото приходит в
// приложение данными (base64) через обычный вызов.
import { api, InputFile, BotApiError } from 'sdk';
import { FILE_RELAY_CHAT_ID } from './config.js';
import { HttpError, base64ToBytes, bytesToBase64, imageType } from './util.js';

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

// Telegram сам делает несколько размеров (обычно от ~90 до ~1280 px). Фото
// показывается в маленьком круге — берём размер от 400 px: чётко и легко.
function pickDisplaySize(sizes) {
  const byWidth = [...sizes].sort((a, b) => a.width - b.width);
  const goodEnough = byWidth.find((s) => s.width >= 400);
  return (goodEnough || byWidth[byWidth.length - 1]).file_id;
}

// Проверяет присланную картинку (base64) и возвращает её байты
export function decodeImage(data, { maxBytes = MAX_PHOTO_BYTES } = {}) {
  const bytes = base64ToBytes(data);
  if (!bytes || !bytes.length) throw new HttpError(400, 'Файл не получен');
  if (bytes.length > maxBytes) throw new HttpError(400, 'Слишком большой файл');
  const type = imageType(bytes);
  if (!type) throw new HttpError(400, 'Это не похоже на фото (нужен JPG, PNG или WEBP)');
  return { bytes, type };
}

export async function uploadPhoto(data) {
  if (!FILE_RELAY_CHAT_ID) {
    throw new HttpError(500, 'Загрузка фото временно недоступна — не задан служебный чат (TELEGRAM_FILE_RELAY_CHAT_ID)');
  }
  const { bytes, type } = decodeImage(data);
  try {
    const msg = await api.sendPhoto({
      chat_id: FILE_RELAY_CHAT_ID,
      photo: new InputFile(bytes, type === 'image/png' ? 'photo.png' : 'photo.jpg', { type }),
      disable_notification: true,
    });
    return pickDisplaySize(msg.photo);
  } catch (e) {
    if (e instanceof BotApiError) throw new HttpError(502, 'Не удалось загрузить фото в Telegram: ' + e.description);
    throw e;
  }
}

// Фото по file_id → { mime, data(base64) }
export async function readPhoto(fileId) {
  try {
    const bytes = await api.getFileContent(fileId);
    return { mime: imageType(bytes) || 'image/jpeg', data: bytesToBase64(bytes) };
  } catch (e) {
    if (e instanceof BotApiError) throw new HttpError(404, 'Фото не найдено');
    throw e;
  }
}
