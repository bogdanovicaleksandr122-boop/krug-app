// Проверка всех функций сервера на локальной копии платформы.
// Запуск: npm test (из корня проекта).
import assert from 'node:assert/strict';
import { setupDb, call, runHandler, initDataFor, apiCalls, apiFailures, schema } from './harness.mjs';
import { db } from './sdk/db.mjs';
import { eq } from 'drizzle-orm';

const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AVr//2Q==';
const ADMIN = { id: 900001, first_name: 'Админ', username: 'boss' };
const ALICE = { id: 111, first_name: 'Алиса', username: 'alice_master', language_code: 'ru' };
const BOB = { id: 222, first_name: 'Боб', username: 'bob' };

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓', name);
  } catch (e) {
    console.error('  ✗', name);
    throw e;
  }
}
const app = (user, method, path, body, extra) => call('app', { method, path, body }, initDataFor(user, extra));
const admin = (method, path, body, user = ADMIN) => call('admin', { method, path, body }, initDataFor(user));
function ok(r) {
  if (!r.ok) throw new Error('Ожидался успех, получено: ' + (r.error === 'INTERNAL' ? r.internal && r.internal.stack : JSON.stringify(r)));
  return r.result;
}
function fails(r, status) {
  assert.equal(r.ok, false, 'ожидалась ошибка, а пришло: ' + JSON.stringify(r.result));
  assert.equal(r.type, 'ENDPOINT_ERROR', 'внутренняя ошибка: ' + (r.internal && r.internal.stack));
  if (status) assert.equal(r.parameters.status, status, r.error);
  return r;
}
const lastCall = (method) => [...apiCalls].reverse().find((c) => c.method === method);

await setupDb();
console.log('Сервер КРУГ — проверки:');

let catalog; let cities; let spec;
await step('категории и города (стартовый каталог)', async () => {
  catalog = ok(await app(ALICE, 'GET', '/api/categories'));
  assert.ok(catalog.length >= 14);
  assert.ok(catalog[0].subcategories.length > 0);
  cities = ok(await app(ALICE, 'GET', '/api/cities'));
  assert.ok(cities.find((c) => c.id === 'sofia'));
  const prices = ok(await app(ALICE, 'GET', '/api/prices'));
  assert.equal(prices.pro_price, 500);
});

await step('неизвестный адрес → 404, кривой запрос → 400', async () => {
  fails(await app(ALICE, 'GET', '/api/nothing'), 404);
  fails(await call('app', { method: 'PATCH', path: '/x' }, initDataFor(ALICE)), 400);
});

await step('подача анкеты + проверки ввода', async () => {
  fails(await app(ALICE, 'POST', '/api/specialists', { name: '', cityId: 'sofia' }), 400);
  fails(await app(ALICE, 'POST', '/api/specialists', {
    name: 'Марта', cityId: 'sofia', categoryId: 'beauty', subcategoryId: 'nails', services: ['Маникюр'],
  }), 400); // нет контактов
  spec = ok(await app(ALICE, 'POST', '/api/specialists', {
    name: 'Марта Маникюр', about: 'Аппаратный МАНИКЮР и педикюр', cityId: 'varna', categoryId: 'beauty', subcategoryId: 'nails',
    services: ['Гель-лак', 'Педикюр'], contactsTelegram: 'https://t.me/Alice_Master', contactsPhone: '+359 88 123 4567',
  }));
  assert.equal(spec.contactsTelegram, '@Alice_Master');
  assert.equal(spec.publicId, String(100000000000 + spec.id));
  const user = await db.select().from(schema.TelegramUser).where(eq(schema.TelegramUser.id, '111')).get();
  assert.equal(user.firstName, 'Алиса');
});

await step('фото к новой анкете (только своей)', async () => {
  fails(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/submission-photo`, { data: JPEG }), 403);
  fails(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/submission-photo`, { data: 'не картинка' }), 400);
  ok(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/submission-photo`, { data: JPEG }));
  assert.equal(lastCall('sendPhoto').params.chat_id, '-100555');
});

await step('админка: чужих не пускает, свой ID показывает', async () => {
  const r = fails(await admin('GET', '/api/admin/pending', null, BOB), 403);
  assert.equal(r.parameters.telegramId, '222');
  const s = ok(await admin('GET', '/api/admin/session'));
  assert.equal(s.user.id, ADMIN.id);
  assert.ok(lastCall('sendMessage').params.text.includes('Вход в админку'));
});

await step('модерация: очередь, фото на проверке, одобрение с уведомлением', async () => {
  const pending = ok(await admin('GET', '/api/admin/pending'));
  const item = pending.find((p) => p.id === spec.id);
  assert.ok(item && item.submitter.username === 'alice_master' && item.city.label === 'Варна');
  assert.equal(item.searchText, undefined);
  const photo = ok(await admin('GET', `/api/admin/specialists/${spec.id}/pending-photo`));
  assert.equal(photo.mime, 'image/jpeg');
  fails(await app(BOB, 'GET', `/api/specialists/${spec.id}`), 404); // ещё не опубликована
  ok(await admin('POST', `/api/admin/specialists/${spec.id}/approve`));
  assert.ok(lastCall('sendMessage').params.text.includes('опубликована'));
  const pub = ok(await app(BOB, 'GET', `/api/specialists/${spec.id}`));
  assert.equal(pub.hasPhoto, true);
  assert.equal(pub.telegramUserId, undefined);
  const ph = ok(await app(BOB, 'GET', `/api/specialists/${spec.id}/photo`));
  assert.ok(ph.data.length > 10);
});

await step('раздел каталога, город, онлайн по стране', async () => {
  const list = ok(await app(BOB, 'GET', '/api/specialists?subcategoryId=nails&cityId=varna'));
  assert.equal(list.length, 1);
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?subcategoryId=nails&cityId=sofia')).length, 0);
  ok(await admin('PUT', `/api/admin/specialists/${spec.id}`, { worksOnline: true }));
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?subcategoryId=nails&cityId=sofia')).length, 1);
  const logs = await db.select().from(schema.SearchLog).all();
  assert.ok(logs.some((l) => l.kind === 'subcategory'));
});

await step('поиск по-русски без учёта регистра и окончаний', async () => {
  for (const q of ['МАНИКЮРА', 'маникюр варна', 'Педикюр', 'Красота', 'Варне', 'гель-лак']) {
    const r = ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent(q)));
    assert.equal(r.length, 1, 'поиск: ' + q);
  }
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent('сантехник'))).length, 0);
  const logs = await db.select().from(schema.SearchLog).all();
  assert.ok(logs.some((l) => l.query === 'маникюра'));
});

await step('по номерам (недавно смотрели) и главная', async () => {
  const r = ok(await app(BOB, 'GET', `/api/specialists?ids=${spec.id},99999`));
  assert.equal(r.length, 1);
  const home = ok(await app(BOB, 'GET', '/api/home?cityId=varna'));
  assert.equal(home.fresh.length, 1);
});

await step('избранное', async () => {
  ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/favorite`));
  ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/favorite`)); // повтор не ломает
  assert.equal(ok(await app(BOB, 'GET', '/api/me/favorites')).length, 1);
  fails(await app(BOB, 'POST', '/api/me/specialists/99999/favorite'), 404);
});

await step('подтверждение владения по username', async () => {
  const r = ok(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/claim`));
  assert.equal(r.verified, true);
  const r2 = ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/claim`));
  assert.equal(r2.verified, false);
  fails(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/claim-request`, { code: 'плохо' }), 400);
  ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/claim-request`, { code: 'KRUG-1234' }));
  assert.ok(lastCall('sendMessage').params.text.includes('KRUG-1234'));
});

await step('«Рекомендую»', async () => {
  fails(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/recommend`), 400); // свою нельзя
  assert.equal(ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/recommend`)).count, 1);
  assert.deepEqual(ok(await app(BOB, 'GET', '/api/me/recommendations')), [spec.id]);
  assert.equal(ok(await app(BOB, 'GET', `/api/specialists/${spec.id}`)).recommendCount, 1);
  assert.equal(ok(await app(BOB, 'DELETE', `/api/me/specialists/${spec.id}/recommend`)).count, 0);
  ok(await app(BOB, 'POST', `/api/me/specialists/${spec.id}/recommend`));
});

await step('правка опубликованной анкеты → на проверку, в каталоге старая версия', async () => {
  fails(await app(BOB, 'PUT', `/api/me/specialists/${spec.id}`, { name: 'Чужая правка' }), 403);
  fails(await app(ALICE, 'PUT', `/api/me/specialists/${spec.id}`, { name: 'Марта Маникюр' }), 400); // без изменений
  const r = ok(await app(ALICE, 'PUT', `/api/me/specialists/${spec.id}`, { name: 'Марта Ногти', services: ['Гель-лак'] }));
  assert.equal(r.specialist.hasPendingChanges, true);
  assert.equal(ok(await app(BOB, 'GET', `/api/specialists/${spec.id}`)).name, 'Марта Маникюр');
  ok(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/photo`, { data: JPEG }));
  const mine = ok(await app(ALICE, 'GET', '/api/me/specialists'));
  assert.ok(mine[0].pendingChanges.photoFileId);
  ok(await admin('POST', `/api/admin/specialists/${spec.id}/reject`, { reason: 'Тест' }));
  assert.equal(ok(await app(ALICE, 'GET', '/api/me/specialists'))[0].editRejectionReason, 'Тест');
  ok(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/dismiss-edit-rejection`));
  ok(await app(ALICE, 'PUT', `/api/me/specialists/${spec.id}`, { name: 'Марта Ногти' }));
  ok(await admin('POST', `/api/admin/specialists/${spec.id}/approve`));
  assert.equal(ok(await app(BOB, 'GET', `/api/specialists/${spec.id}`)).name, 'Марта Ногти');
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent('ногти'))).length, 1);
});

await step('пробный буст — один раз', async () => {
  const r = ok(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/trial-boost`));
  assert.equal(r.days, 3);
  fails(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/trial-boost`), 400);
  await db.update(schema.Specialist).set({ boosted: false }).where(eq(schema.Specialist.id, spec.id));
  fails(await app(ALICE, 'POST', `/api/me/specialists/${spec.id}/trial-boost`), 400);
});

await step('оплата PRO: счёт, проверка, зачисление, повтор не засчитывается', async () => {
  fails(await app(BOB, 'POST', `/api/specialists/${spec.id}/purchase-pro`), 403);
  const inv = ok(await app(ALICE, 'POST', `/api/specialists/${spec.id}/purchase-pro`));
  assert.ok(inv.ok && inv.result.startsWith('https://t.me/$'));
  assert.equal(lastCall('createInvoiceLink').params.subscription_period, 2592000);
  const boostInv = ok(await app(ALICE, 'POST', `/api/specialists/${spec.id}/purchase-boost`, { days: 7 }));
  assert.ok(boostInv.result);
  fails(await app(ALICE, 'POST', `/api/specialists/${spec.id}/purchase-boost`, { days: 5 }), 400);

  await runHandler('pre_checkout_query', { id: 'q1', from: { id: 222 }, invoice_payload: `pro:${spec.id}` });
  assert.equal(lastCall('answerPreCheckoutQuery').params.ok, false);
  await runHandler('pre_checkout_query', { id: 'q2', from: { id: 111 }, invoice_payload: `pro:${spec.id}` });
  assert.equal(lastCall('answerPreCheckoutQuery').params.ok, true);

  const pay = {
    message_id: 1, chat: { id: 111, type: 'private' }, from: { id: 111 },
    successful_payment: {
      currency: 'XTR', total_amount: 500, invoice_payload: `pro:${spec.id}`, telegram_payment_charge_id: 'charge-1',
      subscription_expiration_date: Math.floor(Date.now() / 1000) + 30 * 86400, is_recurring: true, is_first_recurring: true,
    },
  };
  await runHandler('message', pay);
  await runHandler('message', pay);
  const s = await db.select().from(schema.Specialist).where(eq(schema.Specialist.id, spec.id)).get();
  assert.equal(s.pro, true);
  assert.equal(s.proRecurring, true);
  const payments = await db.select().from(schema.Payment).all();
  assert.equal(payments.length, 1);
  assert.equal(payments[0].applied, true);
  fails(await app(ALICE, 'POST', `/api/specialists/${spec.id}/purchase-pro`), 409);
});

await step('оплата буста + незавершённый платёж доделывается при повторе', async () => {
  const msg = {
    message_id: 2, chat: { id: 111, type: 'private' }, from: { id: 111 },
    successful_payment: { currency: 'XTR', total_amount: 200, invoice_payload: `boost:${spec.id}:7`, telegram_payment_charge_id: 'charge-2' },
  };
  await db.insert(schema.Payment).values({ type: 'boost', starsAmount: 200, telegramPaymentChargeId: 'charge-2', applied: false, createdAt: new Date() });
  await runHandler('message', msg);
  const s = await db.select().from(schema.Specialist).where(eq(schema.Specialist.id, spec.id)).get();
  assert.equal(s.boosted, true);
  assert.equal((await db.select().from(schema.Payment).where(eq(schema.Payment.telegramPaymentChargeId, 'charge-2')).get()).applied, true);
});

await step('оплата за удалённую анкету → возврат звёзд', async () => {
  await runHandler('message', {
    message_id: 3, chat: { id: 222, type: 'private' }, from: { id: 222 },
    successful_payment: { currency: 'XTR', total_amount: 200, invoice_payload: 'boost:99999:7', telegram_payment_charge_id: 'charge-3' },
  });
  assert.equal(lastCall('refundStarPayment').params.telegram_payment_charge_id, 'charge-3');
});

await step('PRO: дополнительные подкатегории видны в каталоге и поиске', async () => {
  fails(await app(ALICE, 'PUT', `/api/me/specialists/${spec.id}`, { extraSubcategories: ['nope'] }), 400);
  ok(await app(ALICE, 'PUT', `/api/me/specialists/${spec.id}`, { extraSubcategories: ['massage'] }));
  ok(await admin('POST', `/api/admin/specialists/${spec.id}/approve`));
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?subcategoryId=massage&cityId=varna')).length, 1);
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent('массаж'))).length, 1);
});

await step('статистика: открытия, просмотры, повторы не считаются', async () => {
  const open = ok(await app(BOB, 'POST', '/api/track/open', { platform: 'ios' }, { start_param: `spec_${spec.id}` }));
  assert.equal(open.ok, true);
  ok(await app(BOB, 'POST', '/api/track/open', { platform: 'ios' }, { start_param: `spec_${spec.id}` }));
  assert.equal(await db.$count(schema.AppOpen), 1);
  assert.equal(ok(await app(BOB, 'POST', '/api/track/event', { specialistId: spec.id, type: 'view', source: 'catalog' })).counted, true);
  assert.equal(ok(await app(BOB, 'POST', '/api/track/event', { specialistId: spec.id, type: 'view', source: 'catalog' })).counted, false);
  assert.equal(ok(await app(BOB, 'POST', '/api/track/event', { specialistId: spec.id, type: 'contact', detail: 'phone' })).counted, true);
  assert.equal(ok(await app(ALICE, 'POST', '/api/track/event', { specialistId: spec.id, type: 'view' })).counted, false);
  fails(await app(BOB, 'POST', '/api/track/event', { specialistId: spec.id, type: 'contact', detail: 'x' }), 400);
  const st = ok(await app(ALICE, 'GET', `/api/me/specialists/${spec.id}/stats`));
  assert.equal(st.limited, false);
  assert.equal(st.views.total, 1);
  assert.equal(st.contacts.byType.phone, 1);
  assert.equal(st.daily.length, 30);
  assert.equal(st.daily[29].views, 1);
  fails(await app(BOB, 'GET', `/api/me/specialists/${spec.id}/stats`), 403);
  const home = ok(await app(BOB, 'GET', '/api/home'));
  assert.equal(home.popular.length, 1);
});

let link;
await step('рекламные ссылки и аналитика', async () => {
  link = ok(await admin('POST', '/api/admin/referrals', { name: 'Канал Варна', cost: '10,5', currency: 'EUR', targetPublicId: String(100000000000 + spec.id) }));
  assert.equal(link.code, 'kanal-varna');
  assert.ok(link.url.endsWith('startapp=r_kanal-varna'));
  fails(await admin('POST', '/api/admin/referrals', { name: 'x', code: 'kanal-varna' }), 400);
  const CAROL = { id: 333, first_name: 'Кэрол' };
  const open = ok(await app(CAROL, 'POST', '/api/track/open', {}, { start_param: 'r_kanal-varna' }));
  assert.equal(open.openSpecialistId, spec.id);
  const links = ok(await admin('GET', '/api/admin/referrals'));
  assert.equal(links[0].stats.newUsers, 1);
  assert.equal(links[0].costPerUser, 10.5);
  const det = ok(await admin('GET', `/api/admin/referrals/${link.id}?days=7`));
  assert.equal(det.details.daily.length, 7);
  assert.equal(det.details.users.length, 1);
  ok(await admin('PUT', `/api/admin/referrals/${link.id}`, { archived: true }));
  const an = ok(await admin('GET', '/api/admin/analytics?days=30'));
  assert.equal(an.funnel.opened, 2);
  assert.equal(an.hours.reduce((a, b) => a + b, 0), 2);
  assert.equal(an.weekdays.reduce((a, b) => a + b, 0), 2);
  assert.ok(an.topSearches.length > 0);
  assert.equal(an.payments.length, 2);
  const stats = ok(await admin('GET', '/api/admin/stats'));
  assert.equal(stats.specialists.published, 1);
  assert.equal(ok(await admin('GET', `/api/admin/specialists/${spec.id}/stats?days=7`)).daily.length, 7);
  assert.ok(ok(await admin('GET', '/api/admin/users')).length >= 3);
});

await step('проверка повторов по контактам', async () => {
  const d = ok(await app(BOB, 'POST', '/api/specialists/check-duplicates', { contactsPhone: '0881234567' }));
  assert.equal(d.length, 1);
  assert.equal(ok(await app(BOB, 'POST', '/api/specialists/check-duplicates', { contactsTelegram: '@alice_master' })).length, 1);
  assert.equal(ok(await app(BOB, 'POST', '/api/specialists/check-duplicates', { contactsTelegram: '@someone_else' })).length, 0);
});

await step('«поделиться»: карточка от приложения → сообщение Telegram', async () => {
  const r = ok(await app(BOB, 'POST', `/api/specialists/${spec.id}/share-prepare`, { image: JPEG }));
  assert.ok(r.id.startsWith('prepared_'));
  const saved = lastCall('savePreparedInlineMessage').params;
  assert.equal(saved.user_id, 222);
  assert.ok(saved.result.photo_file_id.startsWith('big_'));
  fails(await app(BOB, 'POST', `/api/specialists/${spec.id}/share-prepare`, {}), 400);
  ok(await app(BOB, 'POST', `/api/specialists/${spec.id}/share-failed`, { reason: 'test <b>', platform: 'ios' }));
});

await step('поддержка: обращение и ответ реплаем', async () => {
  ok(await app(BOB, 'POST', '/api/me/support', { topic: 'Вопрос', message: 'Помогите' }));
  const sent = lastCall('sendMessage');
  const relayMessageId = Number(String(Object.keys(sent).length && (await db.select().from(schema.SupportMessage).get()).relayMessageId));
  await runHandler('message', { message_id: 50, chat: { id: -100555, type: 'private' }, text: 'Ответ', reply_to_message: { message_id: relayMessageId } });
  const reply = lastCall('sendMessage').params;
  assert.equal(reply.chat_id, '222');
  assert.ok(reply.text.includes('Ответ'));
});

await step('бот: /start, /admin только админу', async () => {
  await runHandler('message', { message_id: 1, chat: { id: 222, type: 'private' }, from: { id: 222 }, text: '/start spec_5' });
  assert.ok(lastCall('sendMessage').params.reply_markup.inline_keyboard[0][0].url.endsWith('startapp=spec_5'));
  const before = apiCalls.length;
  await runHandler('message', { message_id: 1, chat: { id: 222, type: 'private' }, from: { id: 222 }, text: '/admin' });
  assert.ok(!apiCalls.slice(before).some((c) => c.method === 'sendMessage' && c.params.text === 'Админка КРУГ'));
  await runHandler('message', { message_id: 1, chat: { id: 900001, type: 'private' }, from: { id: 900001 }, text: '/admin' });
  assert.equal(lastCall('sendMessage').params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://app123.tgcloud.ai/admin.html');
});

await step('поиск из любого чата (inline)', async () => {
  await runHandler('inline_query', { id: 'iq', from: { id: 222 }, query: 'маникюр', offset: '' });
  const ans = lastCall('answerInlineQuery').params;
  assert.equal(ans.results.length, 1);
  assert.ok(ans.results[0].input_message_content.message_text.includes('Марта'));
  await runHandler('inline_query', { id: 'iq2', from: { id: 222 }, query: '', offset: '' });
  assert.equal(lastCall('answerInlineQuery').params.results.length, 1); // избранное
  await runHandler('inline_query', { id: 'iq3', from: { id: 222 }, query: 'зубной', offset: '' });
  assert.equal(lastCall('answerInlineQuery').params.results[0].id, 'not_found');
});

await step('админ: создание, правка, поиск, фото, города, категории', async () => {
  fails(await admin('POST', '/api/admin/specialists', { name: 'Без категории' }), 400);
  fails(await admin('POST', '/api/admin/specialists', { name: 'X', role: 'Y', categoryId: 'beauty', subcategoryId: 'nails', telegramUserId: '424242' }), 400);
  const created = ok(await admin('POST', '/api/admin/specialists', {
    name: 'Иван Сантехник', role: 'Сантехник', categoryId: 'repair', subcategoryId: 'plumber', cityId: 'sofia',
    services: ['Трубы'], contactsPhone: '+359 1', telegramUserId: '222',
  }));
  assert.equal(created.status, 'published');
  assert.equal(created.verified, true);
  assert.equal(ok(await admin('GET', '/api/admin/specialists?search=' + encodeURIComponent('САНТЕХ'))).length, 1);
  assert.equal(ok(await admin('GET', '/api/admin/specialists?search=@bob')).length, 1);
  assert.equal(ok(await admin('GET', `/api/admin/specialists?search=${100000000000 + created.id}`)).length, 1);
  const edited = ok(await admin('PUT', `/api/admin/specialists/${created.id}`, { proExpiresAt: '2030-01-01', pro: true, about: '' }));
  assert.equal(edited.pro, true);
  ok(await admin('POST', `/api/admin/specialists/${created.id}/photo`, { data: JPEG }));
  ok(await admin('GET', `/api/admin/specialists/${created.id}/photo`));
  const city = ok(await admin('POST', '/api/admin/cities', { label: 'Краков', country: 'Poland' }));
  assert.equal(city.id, 'krakov');
  assert.equal(ok(await admin('POST', '/api/admin/cities', { label: 'Краков', country: 'Poland' })).id, 'krakov-2');
  ok(await admin('PUT', '/api/admin/subcategories/plumber', { label: 'Водопроводчик' }));
  assert.equal(ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent('водопроводчик'))).length, 1);
  ok(await admin('PUT', '/api/admin/categories/repair', { label: 'Ремонт' }));
  ok(await admin('PUT', '/api/admin/cities/krakov', { isDefault: false }));
  const prices = ok(await admin('PUT', '/api/admin/prices', { pro_price: 700, boost_price_7: 250, boost_price_30: 650 }));
  assert.equal(prices.pro_price, 700);
  fails(await admin('PUT', '/api/admin/prices', { pro_price: 0 }), 400);
});

await step('импорт CSV (кавычки, запятые, новые города/категории)', async () => {
  const csv = '﻿country,city,category,subcategory,name,role,about,services,contactsPhone,status,verified,online\r\n'
    + 'Poland,Варшава,Новая категория,Новая подкатегория,"Пётр ""Мастер"", ИП",Мастер,"Многострочное\nописание",Ремонт|Покраска,\'+48 123,published,да,нет\r\n'
    + 'Bulgaria,София,Красота и уход,Маникюр/педикюр,Нина,,,,,pending,,\r\n'
    + ',,,,,,,,,,,\r\n';
  const r = ok(await admin('POST', '/api/admin/specialists/bulk-csv', { csv }));
  assert.equal(r.createdSpecialists, 2, JSON.stringify(r));
  assert.deepEqual(r.createdCities, ['Варшава']);
  assert.deepEqual(r.createdCategories, ['Новая категория']);
  const found = ok(await app(BOB, 'GET', '/api/specialists?search=' + encodeURIComponent('покраска')));
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Пётр "Мастер", ИП');
});

await step('рассылка порциями', async () => {
  const r = ok(await admin('POST', '/api/admin/broadcast', { text: 'Привет' }));
  assert.equal(r.total, 3);
  assert.equal(r.sent, 3);
  assert.equal(r.next, null);
});

await step('бэкап: файл в служебный чат, CSV админу', async () => {
  const st = ok(await admin('GET', '/api/admin/backup/status'));
  assert.equal(st.chatConfigured, true);
  const r = ok(await admin('POST', '/api/admin/backup/run'));
  assert.ok(r.fileName.endsWith('.json'));
  const doc = lastCall('sendDocument').params;
  assert.equal(doc.chat_id, '-100555');
  const json = JSON.parse(new TextDecoder().decode(doc.document.bytes));
  assert.equal(json.format, 'krug-backup');
  assert.equal(json.tables.Specialist.length, 4);
  assert.equal(json.tables.Specialist[0].searchText, undefined);
  const csv = ok(await admin('POST', '/api/admin/backup/specialists-csv'));
  assert.equal(csv.count, 4);
  assert.equal(lastCall('sendDocument').params.chat_id, 900001);
  apiFailures.sendDocument = 'Forbidden: bot was blocked by the user';
  fails(await admin('POST', '/api/admin/backup/specialists-csv'), 502);
  delete apiFailures.sendDocument;
  fails(await admin('POST', '/api/admin/backup/restore-start'), 409);
  fails(await admin('POST', '/api/admin/backup/restore', { table: 'Specialist', rows: [] }), 409);
});

await step('фоновые задачи: снятие истёкшего PRO, напоминания, очередь задач', async () => {
  const { runNotifications, expireStatuses } = await import('../tgcloud/lib/notifications.js');
  const past = new Date(Date.now() - 1000);
  await db.update(schema.Specialist).set({ pro: true, proRecurring: false, proExpiresAt: past }).where(eq(schema.Specialist.id, spec.id));
  await expireStatuses();
  assert.equal((await db.select().from(schema.Specialist).where(eq(schema.Specialist.id, spec.id)).get()).pro, false);
  const soon = new Date(Date.now() + 2 * 86400000);
  await db.update(schema.Specialist).set({ pro: true, proExpiresAt: soon, proReminderFor: null }).where(eq(schema.Specialist.id, spec.id));
  // Понедельник 12:00 по Софии
  const monday = new Date('2026-12-07T10:00:00Z');
  const res = await runNotifications(monday);
  assert.equal(res.reminders >= 1, true);
  assert.equal(res.digest, 1);
  assert.equal((await runNotifications(monday)).digest, 0); // второй раз не шлём
  assert.deepEqual(await runNotifications(new Date('2026-12-07T22:00:00Z')), { skipped: 'ночь' });
  ok(await app(BOB, 'POST', '/api/maintenance/tick'));
  const st = ok(await admin('GET', '/api/admin/maintenance/status'));
  assert.equal(st.length, 4);
  ok(await admin('POST', '/api/admin/maintenance/run'));
});

await step('ограничение частоты запросов', async () => {
  const DAVE = { id: 444, first_name: 'Дэйв' };
  let last;
  for (let i = 0; i < 6; i += 1) last = await app(DAVE, 'POST', '/api/me/support', { topic: 't', message: 'm' + i });
  fails(last, 429);
});

await step('устаревшие данные запуска не принимаются', async () => {
  const r = await call('app', { method: 'GET', path: '/api/me/favorites' }, { user: BOB, auth_date: Math.floor(Date.now() / 1000) - 2 * 86400 });
  fails(r, 401);
  // публичные запросы работают
  ok(await call('app', { method: 'GET', path: '/api/cities' }, { user: BOB, auth_date: 1 }));
});

await step('удаление анкеты владельцем — со всеми связями', async () => {
  fails(await app(BOB, 'DELETE', `/api/me/specialists/${spec.id}`), 403);
  await db.update(schema.Specialist).set({ proRecurring: true }).where(eq(schema.Specialist.id, spec.id));
  ok(await app(ALICE, 'DELETE', `/api/me/specialists/${spec.id}`));
  assert.equal(lastCall('editUserStarSubscription').params.telegram_payment_charge_id, 'charge-1');
  assert.equal(await db.$count(schema.Favorite), 0);
  assert.equal(await db.$count(schema.Recommendation), 0);
  assert.equal(await db.$count(schema.SpecialistEvent), 0);
  const p = await db.select().from(schema.Payment).where(eq(schema.Payment.telegramPaymentChargeId, 'charge-1')).get();
  assert.equal(p.specialistId, null);
  assert.equal(p.specialistName, 'Марта Ногти');
});

console.log(`\nВсё в порядке, проверок пройдено: ${passed}.`);
