// Проверка приложения и админки в настоящем браузере (Chromium, размер телефона).
// Telegram заменён заглушкой (dev/telegram-stub.js), сервер — локальная копия
// платформы. Запуск: npm run test:ui. Снимки экрана — в папку из KRUG_SHOTS (если задана).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { startServer } from './server.mjs';
import { call, initDataFor } from './harness.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.KRUG_SHOTS || null;
const STUB = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'telegram-stub.js');
const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AVr//2Q==';
const ALICE = { id: 111, first_name: 'Алиса', username: 'alice_master' };
const BOB = { id: 222, first_name: 'Боб', username: 'bob' };
const ADMIN = { id: 900001, first_name: 'Админ', username: 'boss' };

const server = await startServer(8787);
const base = 'http://localhost:8787';

// Данные: одна опубликованная анкета с фото и одна на проверке
await call('app', { method: 'GET', path: '/api/categories' }, initDataFor(ALICE));
const spec = (await call('app', { method: 'POST', path: '/api/specialists', body: {
  name: 'Марта Маникюр', about: 'Аппаратный маникюр', cityId: 'sofia', categoryId: 'beauty', subcategoryId: 'nails',
  services: ['Гель-лак'], contactsTelegram: '@alice_master', contactsPhone: '+359 88 123 4567',
} }, initDataFor(ALICE))).result;
await call('app', { method: 'POST', path: `/api/me/specialists/${spec.id}/submission-photo`, body: { data: JPEG } }, initDataFor(ALICE));
await call('admin', { method: 'POST', path: `/api/admin/specialists/${spec.id}/approve` }, initDataFor(ADMIN));
await call('app', { method: 'POST', path: `/api/me/specialists/${spec.id}/claim` }, initDataFor(ALICE));
const pending = (await call('app', { method: 'POST', path: '/api/specialists', body: {
  name: 'Олег Сантехник', cityId: 'sofia', categoryId: 'repair', subcategoryId: 'plumber', contactsPhone: '+359 88 999 0000',
} }, initDataFor(BOB))).result;

const browser = await chromium.launch();
let passed = 0;
async function step(name, fn) {
  try { await fn(); passed += 1; console.log('  ✓', name); } catch (e) { console.error('  ✗', name); throw e; }
}
async function openPage(file, { user, none = false, scheme = 'light' } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.addInitScript(({ u, n, s }) => { window.__TG_USER = u; window.__TG_NONE = n; window.__TG_SCHEME = s; }, { u: user, n: none, s: scheme });
  await page.route('https://telegram.org/**', (r) => r.fulfill({ path: STUB, contentType: 'text/javascript' }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/${file}`);
  return page;
}
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, name + '.png') }) : null);
const events = (page) => page.evaluate(() => window.__tgEvents);

console.log('Приложение в браузере — проверки:');

await step('главная: категории, город, новые анкеты, фото', async () => {
  const page = await openPage('index.html', { user: BOB });
  await page.getByText('Красота и уход').first().waitFor();
  await page.getByText('Марта Маникюр').first().waitFor();
  // Фото грузятся, когда кружок появляется на экране
  await page.locator('img[data-photo]').first().scrollIntoViewIfNeeded();
  await page.waitForSelector('img[data-photo][src^="data:image/jpeg"]');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, '1-home');
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('раздел каталога → анкета → избранное → «Поделиться» картинкой', async () => {
  const page = await openPage('index.html', { user: BOB });
  await page.getByText('Красота и уход').first().click();
  await page.locator('#pickerSheet .sheet-option', { hasText: 'Маникюр/педикюр' }).click();
  await page.locator('#screen-list.active').getByText('Марта Маникюр').first().waitFor();
  await shot(page, '2-list');
  await page.locator('#screen-list.active .fav-btn').first().click();
  await page.waitForFunction(() => document.querySelector('#screen-list.active .fav-btn.active'));
  await page.locator('#screen-list.active .spec-card-top').first().click();
  await page.locator('#screen-profile.active').getByText('Аппаратный маникюр').waitFor();
  await shot(page, '3-profile');
  await page.locator('#screen-profile .iconbtn[onclick="shareSpecialist()"]').click();
  await page.waitForFunction(() => window.__tgEvents.some((e) => e[0] === 'shareMessage'));
  const fav = await call('app', { method: 'GET', path: '/api/me/favorites' }, initDataFor(BOB));
  assert.equal(fav.result.length, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('поиск по-русски', async () => {
  const page = await openPage('index.html', { user: BOB });
  await page.getByText('Красота и уход').first().waitFor();
  await page.fill('#home-search-input', 'МАНИКЮРА');
  await page.press('#home-search-input', 'Enter');
  await page.locator('#screen-list.active').getByText('Марта Маникюр').first().waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('кабинет владельца и статистика', async () => {
  const page = await openPage('index.html', { user: ALICE });
  await page.getByText('Красота и уход').first().waitFor();
  await page.evaluate(() => openCabinet());
  await page.locator('#screen-cabinet.active').getByText('Марта Маникюр').first().waitFor();
  await shot(page, '4-cabinet');
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('тёмная тема', async () => {
  const page = await openPage('index.html', { user: BOB, scheme: 'dark' });
  await page.getByText('Марта Маникюр').first().waitFor();
  await shot(page, '5-home-dark');
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('открыто не в Telegram — понятное сообщение, без падений', async () => {
  const page = await openPage('index.html', { none: true });
  await page.waitForTimeout(1500);
  await shot(page, '6-no-telegram');
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('админка: модерация с фото, одобрение', async () => {
  await call('app', { method: 'POST', path: `/api/me/specialists/${pending.id}/submission-photo`, body: { data: JPEG } }, initDataFor(BOB));
  const page = await openPage('admin.html', { user: ADMIN });
  await page.getByText('Олег Сантехник').first().waitFor();
  await page.waitForSelector('img[data-pending-photo][src^="data:"]');
  await shot(page, '7-admin-pending');
  await page.locator(`button[onclick="approveSubmission(${pending.id})"]`).click();
  await page.waitForFunction(() => !document.body.innerText.includes('Олег Сантехник') || document.querySelector('.toast.show'));
  const pub = await call('app', { method: 'GET', path: `/api/specialists/${pending.id}` }, initDataFor(BOB));
  assert.equal(pub.ok, true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('админка: все анкеты с фото, бэкапы, фоновые задачи, статистика', async () => {
  const page = await openPage('admin.html', { user: ADMIN });
  await page.locator('.admin-tab[data-tab="all"]').click();
  await page.waitForSelector('img[data-admin-photo][src^="data:"]');
  await page.locator('.admin-tab[data-tab="backup"]').click();
  await page.getByText('Снятие истёкших PRO и буста').waitFor();
  await shot(page, '8-admin-backup');
  await page.getByRole('button', { name: 'Запустить' }).click();
  await page.waitForSelector('.toast.show');
  for (const tab of ['import', 'catalog', 'stats', 'referrals', 'prices', 'broadcast']) {
    const t = page.locator(`.admin-tab[data-tab="${tab}"]`);
    if (await t.count()) await t.click();
    await page.waitForTimeout(400);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

await step('админка: чужой аккаунт видит свой ID, вне Telegram — подсказку /admin', async () => {
  const page = await openPage('admin.html', { user: BOB });
  await page.getByText('Ваш Telegram ID').waitFor();
  assert.ok((await page.innerText('#login-status')).includes('222'));
  await shot(page, '9-admin-denied');
  await page.close();
  const page2 = await openPage('admin.html', { none: true });
  await page2.getByText('/admin').waitFor();
  await page2.close();
});

await browser.close();
server.close();
console.log(`\nВсё в порядке, проверок пройдено: ${passed}.`);
