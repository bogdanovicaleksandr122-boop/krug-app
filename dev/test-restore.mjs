// Проверка переезда: бэкап в формате старого сервера (Railway, Postgres) →
// восстановление через админку → данные на месте, поиск работает, повторный
// бэкап совпадает с исходным.
import assert from 'node:assert/strict';
import { setupDb, call, initDataFor, apiCalls } from './harness.mjs';

const ADMIN = { id: 900001, first_name: 'Админ' };
const admin = async (method, path, body) => {
  const r = await call('admin', { method, path, body }, initDataFor(ADMIN));
  if (!r.ok) throw new Error(JSON.stringify(r.error === 'INTERNAL' ? r.internal.stack : r));
  return r.result;
};
const app = async (method, path) => {
  const r = await call('app', { method, path }, initDataFor({ id: 5 }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.result;
};

// Так выглядел файл krug-backup-ГГГГ-ММ-ДД.json.gz со старого сервера (Prisma)
const old = {
  format: 'krug-backup',
  version: 1,
  createdAt: '2026-11-30T03:00:00.000Z',
  tables: {
    Category: [{ id: 'beauty', label: 'Красота и уход', icon: 'sparkle', sortOrder: 0 }],
    Subcategory: [{ id: 'nails', categoryId: 'beauty', label: 'Маникюр/педикюр', sortOrder: 0 },
      { id: 'hair', categoryId: 'beauty', label: 'Парикмахер/Барбер', sortOrder: 1 }],
    City: [{ id: 'sofia', label: 'София', country: 'Bulgaria', sortOrder: 0, isDefault: true }],
    Admin: [{ id: 1, username: 'admin', passwordHash: 'x', role: 'admin' }],
    ReferralLink: [{ id: 3, code: 'promo', name: 'Промо', channel: '@ch', cost: 12.5, currency: 'EUR', note: null, targetSpecialistId: 105, archived: false, createdAt: '2026-10-01T10:00:00.000Z' }],
    Specialist: Array.from({ length: 120 }, (_, i) => ({
      id: 101 + i, telegramUserId: i === 0 ? '777' : null, name: `Мастер ${i}`, langs: ['RU'], role: 'Маникюр/педикюр',
      about: i === 4 ? 'Делаю НАРАЩИВАНИЕ ногтей' : 'Описание', services: ['Гель-лак'], contactsTelegram: null, contactsInstagram: null,
      contactsPhone: '+359 88 000 00' + String(i).padStart(2, '0'), contactsWebsite: null, locationAddress: null,
      cityId: 'sofia', categoryId: 'beauty', subcategoryId: 'nails', status: i === 1 ? 'pending' : 'published',
      rejectionReason: null, editRejectionReason: null, editRejectedAt: null, verified: i === 0, pro: i === 0,
      proExpiresAt: i === 0 ? '2027-01-01T00:00:00.000Z' : null, boosted: false, boostedUntil: null, photoFileId: null,
      pendingChanges: i === 2 ? { about: 'Новое' } : null, worksOnline: false, extraSubcategories: i === 0 ? ['hair'] : [],
      proRecurring: false, proReminderFor: null, boostReminderFor: null, trialBoostUsedAt: null,
      createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
    })),
    Favorite: [{ telegramUserId: '777', specialistId: 103, createdAt: '2026-10-02T10:00:00.000Z' }],
    Recommendation: [{ telegramUserId: '777', specialistId: 104, createdAt: '2026-10-02T10:00:00.000Z' },
      { telegramUserId: '778', specialistId: 104, createdAt: '2026-10-02T10:00:00.000Z' }],
    Payment: [{ id: 1, specialistId: 101, specialistName: 'Мастер 0', telegramUserId: '777', type: 'pro', starsAmount: 500, durationDays: null, telegramPaymentChargeId: 'c1', isSubscription: false, isRenewal: false, createdAt: '2026-10-05T10:00:00.000Z' }],
    ModerationLog: [{ id: 1, specialistId: 101, adminId: 1, action: 'approve', reason: null, createdAt: '2026-09-02T10:00:00.000Z' }],
    AppSetting: [{ key: 'pro_price', value: '450' }, { key: 'backup_last_at', value: '2026-11-30T03:00:00.000Z' }],
    SupportMessage: [{ id: 1, relayChatId: '-100', relayMessageId: 77, telegramUserId: '777', createdAt: '2026-10-05T10:00:00.000Z' }],
    TelegramUser: [{ id: '777', username: 'owner', firstName: 'Ольга', lastName: null, languageCode: 'ru', lastIp: '1.2.3.4', firstSeenAt: '2026-09-01T10:00:00.000Z', lastSeenAt: '2026-11-01T10:00:00.000Z', firstSource: 'ref', referralLinkId: 3 },
      { id: '778', username: null, firstName: 'Пётр', lastName: null, languageCode: 'uk', lastIp: null, firstSeenAt: '2026-09-01T10:00:00.000Z', lastSeenAt: '2026-09-01T10:00:00.000Z', firstSource: null, referralLinkId: null }],
    AppOpen: [{ id: 1, telegramUserId: '777', source: 'ref', referralLinkId: 3, specialistId: null, isNewUser: true, platform: 'ios', authDate: 1, createdAt: '2026-09-01T10:00:00.000Z' }],
    SpecialistEvent: [{ id: 1, specialistId: 101, telegramUserId: '778', type: 'view', detail: null, source: 'catalog', createdAt: new Date(Date.now() - 86400000).toISOString() }],
    SearchLog: [{ id: 1, telegramUserId: '778', kind: 'text', query: 'Маникюр', subcategoryId: null, cityId: null, resultsCount: 3, createdAt: new Date().toISOString() }],
  },
};

await setupDb();
console.log('Переезд со старого сервера — проверки:');

// Новая база: приложение уже успело открыться и создать стартовый каталог
await app('GET', '/api/categories');
const check = await admin('GET', '/api/admin/backup/restore-check');
assert.equal(check.empty, true);

// Так же, как это делает страница админки: начать, таблицы по порядку порциями по 50, закончить
await admin('POST', '/api/admin/backup/restore-start');
for (const table of check.tables) {
  const rows = old.tables[table] || [];
  for (let i = 0; i < rows.length; i += 50) {
    await admin('POST', '/api/admin/backup/restore', { table, rows: rows.slice(i, i + 50) });
  }
}
// Повтор порции безопасен
const again = await admin('POST', '/api/admin/backup/restore', { table: 'Favorite', rows: old.tables.Favorite });
assert.equal(again.inserted, 0);
let afterId = 0;
for (;;) {
  const r = await admin('POST', '/api/admin/backup/reindex', { afterId });
  afterId = r.lastId;
  if (r.done) break;
}
await admin('POST', '/api/admin/backup/restore-finish');
console.log('  ✓ восстановление порциями + пересчёт поиска');

const counts = await admin('GET', '/api/admin/backup/counts');
for (const [table, rows] of Object.entries(old.tables)) {
  if (table === 'Admin') continue;
  const expected = ['Category', 'Subcategory', 'City'].includes(table) ? rows.length : rows.length;
  if (['Category', 'Subcategory', 'City', 'AppSetting'].includes(table)) assert.ok(counts[table] >= expected, table);
  else assert.equal(counts[table], expected, table);
}
console.log('  ✓ все строки на месте');

const sofiaNails = await app('GET', '/api/specialists?subcategoryId=nails&cityId=sofia');
assert.equal(sofiaNails.length, 119); // одна анкета на проверке
assert.equal(sofiaNails[0].id, 101); // PRO первым
assert.equal((await app('GET', '/api/specialists?search=' + encodeURIComponent('наращивание'))).length, 1);
assert.equal((await app('GET', '/api/specialists?subcategoryId=hair&cityId=sofia')).length, 1); // доп. подкатегория PRO
assert.equal((await app('GET', '/api/specialists/104')).recommendCount, 2);
assert.equal((await app('GET', '/api/prices')).pro_price, 450);
console.log('  ✓ каталог, поиск, PRO, рекомендации, цены');

// Новые анкеты получают номера после старых
const created = await call('app', { method: 'POST', path: '/api/specialists', body: {
  name: 'Новая', cityId: 'sofia', categoryId: 'beauty', subcategoryId: 'nails', contactsPhone: '+359 88 999 9999',
} }, initDataFor({ id: 9 }));
assert.equal(created.result.id, 221);
console.log('  ✓ номера новых анкет продолжаются после старых');

const an = await admin('GET', '/api/admin/analytics?days=30');
assert.equal(an.users.total, 3);
const links = await admin('GET', '/api/admin/referrals');
assert.equal(links[0].stats.newUsers, 1);
assert.equal(links[0].target.publicId, '100000000105');
console.log('  ✓ статистика и рекламные ссылки');

// Повторный бэкап содержит то же самое
await admin('POST', '/api/admin/backup/run');
const doc = apiCalls.reverse().find((c) => c.method === 'sendDocument').params;
const fresh = JSON.parse(new TextDecoder().decode(doc.document.bytes));
const s101 = fresh.tables.Specialist.find((s) => s.id === 101);
assert.equal(new Date(s101.proExpiresAt).toISOString(), '2027-01-01T00:00:00.000Z');
assert.deepEqual(s101.extraSubcategories, ['hair']);
assert.deepEqual(fresh.tables.Specialist.find((s) => s.id === 103).pendingChanges, { about: 'Новое' });
assert.equal(fresh.tables.Payment[0].applied, true);
assert.equal(fresh.tables.TelegramUser[0].lastIp, '1.2.3.4');
console.log('  ✓ новый бэкап совпадает с исходными данными');

// В непустую базу восстановить нельзя
const blocked = await call('admin', { method: 'POST', path: '/api/admin/backup/restore-start' }, initDataFor(ADMIN));
assert.equal(blocked.parameters.status, 409);
const blocked2 = await call('admin', { method: 'POST', path: '/api/admin/backup/restore', body: { table: 'Favorite', rows: [] } }, initDataFor(ADMIN));
assert.equal(blocked2.parameters.status, 409);
console.log('  ✓ в непустую базу восстановление запрещено');
console.log('\nПереезд проверен.');
