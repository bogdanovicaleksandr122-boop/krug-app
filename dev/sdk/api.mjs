// Локальная замена Bot API: ничего никуда не отправляет, а записывает вызовы в
// apiCalls и возвращает правдоподобные ответы — чтобы проверять код без бота.
import { BotApiError } from './errors.mjs';

export const apiCalls = [];
export const apiFailures = {}; // метод → описание ошибки (для проверки обработки ошибок)
let messageId = 1000;
// Крошечная настоящая JPEG-картинка 1×1 — «скачанное фото»
const TINY_JPEG = Uint8Array.from(Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AVr//2Q==', 'base64'));

function fake(method, params) {
  messageId += 1;
  switch (method) {
    case 'sendMessage': case 'sendDocument': return { message_id: messageId, chat: { id: params.chat_id } };
    case 'sendPhoto': return { message_id: messageId, photo: [
      { file_id: `small_${messageId}`, width: 90, height: 90 },
      { file_id: `photo_${messageId}`, width: 400, height: 400 },
      { file_id: `big_${messageId}`, width: 1280, height: 1280 },
    ] };
    case 'createInvoiceLink': return `https://t.me/$invoice_${messageId}`;
    case 'savePreparedInlineMessage': return { id: `prepared_${messageId}`, expiration_date: 0 };
    case 'getMe': return { id: 1, username: 'krugspace_bot', is_bot: true };
    default: return true;
  }
}

export const api = new Proxy({}, {
  get(_, method) {
    if (method === 'getFileContent') {
      return async (fileId) => { apiCalls.push({ method, params: { file_id: fileId } }); return TINY_JPEG; };
    }
    return async (params = {}) => {
      apiCalls.push({ method, params });
      if (apiFailures[method]) throw new BotApiError(method, 400, apiFailures[method], {});
      return fake(method, params);
    };
  },
});
export default api;
