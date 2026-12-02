// Таблицы базы КРУГ (встроенная база Telegram Serverless, SQLite).
// Названия таблиц и полей — те же, что были в Postgres на Railway: так старый
// бэкап загружается в новую базу без переименований.
//
// Важно про эту базу:
// - Внешних ключей нет. Связи (анкета → избранное, рекомендации, события…)
//   поддерживает код: при удалении анкеты он сам удаляет связанные записи
//   (см. lib/specialists.js → deleteSpecialist).
// - Даты хранятся числом (миллисекунды), в коде — обычные Date.
// - Изменение схемы: после деплоя нужен `npx tgcloud migrate` (в GitHub Actions
//   он запускается сам и применяет только безопасные изменения — добавления).
//   Удалять поля/таблицы — только через .deprecated() и осознанно.
import { table, integer, text, real, boolean, json, index, uniqueIndex, primaryKey } from 'sdk/db';

const ts = (name) => integer(name, { mode: 'timestamp_ms' });

export const Category = table('Category', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  icon: text('icon').notNull(),
  sortOrder: integer('sortOrder').notNull().default(0),
});

export const Subcategory = table('Subcategory', {
  id: text('id').primaryKey(),
  categoryId: text('categoryId').notNull(),
  label: text('label').notNull(),
  sortOrder: integer('sortOrder').notNull().default(0),
}, (t) => ({
  byCategory: index('Subcategory_categoryId_idx').on(t.categoryId),
}));

export const City = table('City', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  country: text('country').notNull().default('Bulgaria'),
  sortOrder: integer('sortOrder').notNull().default(0),
  isDefault: boolean('isDefault').notNull().default(false),
});

export const Specialist = table('Specialist', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  telegramUserId: text('telegramUserId'),
  name: text('name').notNull(),
  role: text('role').notNull(),
  about: text('about').notNull().default(''),
  services: json('services').notNull().default([]),
  contactsTelegram: text('contactsTelegram'),
  contactsInstagram: text('contactsInstagram'),
  contactsPhone: text('contactsPhone'),
  contactsWebsite: text('contactsWebsite'),
  locationAddress: text('locationAddress'),
  cityId: text('cityId'),
  categoryId: text('categoryId').notNull(),
  subcategoryId: text('subcategoryId').notNull(),
  status: text('status').notNull().default('pending'), // pending / published / rejected
  rejectionReason: text('rejectionReason'),
  editRejectionReason: text('editRejectionReason'),
  editRejectedAt: ts('editRejectedAt'),
  verified: boolean('verified').notNull().default(false),
  pro: boolean('pro').notNull().default(false),
  proExpiresAt: ts('proExpiresAt'),
  boosted: boolean('boosted').notNull().default(false),
  boostedUntil: ts('boostedUntil'),
  photoFileId: text('photoFileId'),
  pendingChanges: json('pendingChanges'),
  // Работает онлайн / по всей стране — видна во всех городах той же страны
  worksOnline: boolean('worksOnline').notNull().default(false),
  // Дополнительные подкатегории (id) — действуют только пока активен PRO
  extraSubcategories: json('extraSubcategories').notNull().default([]),
  proRecurring: boolean('proRecurring').notNull().default(false),
  proReminderFor: ts('proReminderFor'),
  boostReminderFor: ts('boostReminderFor'),
  trialBoostUsedAt: ts('trialBoostUsedAt'),
  createdAt: ts('createdAt').notNull(),
  updatedAt: ts('updatedAt').notNull(),
  // Новое по сравнению с Postgres. Считается кодом (lib/specialists.js):
  // сколько раз анкету рекомендовали — для сортировки без подсчёта на каждый запрос;
  recommendCount: integer('recommendCount').notNull().default(0),
  // весь текст анкеты маленькими буквами для поиска (SQLite сам не умеет искать
  // без учёта регистра по русским буквам);
  searchText: text('searchText').notNull().default(''),
  // названия дополнительных подкатегорий для поиска (действуют только с PRO).
  extraSearchText: text('extraSearchText').notNull().default(''),
}, (t) => ({
  catalog: index('Specialist_status_subcategoryId_cityId_idx').on(t.status, t.subcategoryId, t.cityId),
  owner: index('Specialist_telegramUserId_idx').on(t.telegramUserId),
  fresh: index('Specialist_status_createdAt_idx').on(t.status, t.createdAt),
}));

export const Favorite = table('Favorite', {
  telegramUserId: text('telegramUserId').notNull(),
  specialistId: integer('specialistId').notNull(),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.telegramUserId, t.specialistId] }),
  bySpecialist: index('Favorite_specialistId_idx').on(t.specialistId),
}));

// «Рекомендую»: один голос от одного аккаунта Telegram за анкету
export const Recommendation = table('Recommendation', {
  telegramUserId: text('telegramUserId').notNull(),
  specialistId: integer('specialistId').notNull(),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.telegramUserId, t.specialistId] }),
  bySpecialist: index('Recommendation_specialistId_idx').on(t.specialistId),
}));

// История платежей не удаляется вместе с анкетой (specialistId обнуляется,
// имя анкеты остаётся в specialistName).
export const Payment = table('Payment', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  specialistId: integer('specialistId'),
  specialistName: text('specialistName'),
  telegramUserId: text('telegramUserId'),
  type: text('type').notNull(), // pro / boost
  starsAmount: integer('starsAmount').notNull(),
  durationDays: integer('durationDays'),
  telegramPaymentChargeId: text('telegramPaymentChargeId'),
  isSubscription: boolean('isSubscription').notNull().default(false),
  isRenewal: boolean('isRenewal').notNull().default(false),
  // Новое: PRO/буст по этому платежу уже включён. Транзакций в этой базе нет,
  // поэтому платёж сначала записывается, потом включается статус, потом ставится
  // эта отметка — если что-то прервалось, повтор от Telegram доделает работу.
  applied: boolean('applied').notNull().default(true),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  // Один платёж Telegram — одна запись (повтор уведомления не засчитывается дважды)
  charge: uniqueIndex('Payment_telegramPaymentChargeId_key').on(t.telegramPaymentChargeId),
  bySpecialist: index('Payment_specialistId_idx').on(t.specialistId),
}));

export const ModerationLog = table('ModerationLog', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  specialistId: integer('specialistId').notNull(),
  adminId: integer('adminId'), // из старой базы (вход по паролю), больше не заполняется
  adminTelegramId: text('adminTelegramId'),
  action: text('action').notNull(),
  reason: text('reason'),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  bySpecialist: index('ModerationLog_specialistId_idx').on(t.specialistId),
}));

// Настройки ключ-значение: цены, время последних фоновых задач, бэкапа и т.п.
export const AppSetting = table('AppSetting', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

// Какое сообщение в служебном чате поддержки принадлежит какому пользователю
export const SupportMessage = table('SupportMessage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  relayChatId: text('relayChatId').notNull(),
  relayMessageId: integer('relayMessageId').notNull(),
  telegramUserId: text('telegramUserId').notNull(),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  relay: uniqueIndex('SupportMessage_relayChatId_relayMessageId_key').on(t.relayChatId, t.relayMessageId),
}));

export const TelegramUser = table('TelegramUser', {
  id: text('id').primaryKey(), // Telegram ID строкой
  username: text('username'),
  firstName: text('firstName'),
  lastName: text('lastName'),
  languageCode: text('languageCode'),
  lastIp: text('lastIp'), // из старой базы; платформа не сообщает IP
  firstSeenAt: ts('firstSeenAt').notNull(),
  lastSeenAt: ts('lastSeenAt').notNull(),
  firstSource: text('firstSource'), // ref / share / direct — откуда пришёл впервые
  referralLinkId: integer('referralLinkId'),
}, (t) => ({
  byLink: index('TelegramUser_referralLinkId_idx').on(t.referralLinkId),
  byFirstSeen: index('TelegramUser_firstSeenAt_idx').on(t.firstSeenAt),
}));

// Рекламная ссылка t.me/<бот>/<app>?startapp=r_<code>
export const ReferralLink = table('ReferralLink', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  channel: text('channel'),
  cost: real('cost'),
  currency: text('currency'),
  note: text('note'),
  targetSpecialistId: integer('targetSpecialistId'),
  archived: boolean('archived').notNull().default(false),
  createdAt: ts('createdAt').notNull(),
});

// Каждое открытие мини-приложения
export const AppOpen = table('AppOpen', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  telegramUserId: text('telegramUserId').notNull(),
  source: text('source').notNull(),
  referralLinkId: integer('referralLinkId'),
  specialistId: integer('specialistId'),
  isNewUser: boolean('isNewUser').notNull().default(false),
  platform: text('platform'),
  authDate: integer('authDate'),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  launch: uniqueIndex('AppOpen_telegramUserId_authDate_key').on(t.telegramUserId, t.authDate),
  byDate: index('AppOpen_createdAt_idx').on(t.createdAt),
  byLink: index('AppOpen_referralLinkId_createdAt_idx').on(t.referralLinkId, t.createdAt),
  byUser: index('AppOpen_telegramUserId_createdAt_idx').on(t.telegramUserId, t.createdAt),
}));

// Действия с анкетами: просмотр, нажатие на контакт, «поделиться»
export const SpecialistEvent = table('SpecialistEvent', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  specialistId: integer('specialistId').notNull(),
  telegramUserId: text('telegramUserId').notNull(),
  type: text('type').notNull(),
  detail: text('detail'),
  source: text('source'),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  bySpecialist: index('SpecialistEvent_specialistId_type_createdAt_idx').on(t.specialistId, t.type, t.createdAt),
  byType: index('SpecialistEvent_type_createdAt_idx').on(t.type, t.createdAt),
  byUser: index('SpecialistEvent_telegramUserId_createdAt_idx').on(t.telegramUserId, t.createdAt),
}));

// Что ищут и какие разделы открывают
export const SearchLog = table('SearchLog', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  telegramUserId: text('telegramUserId').notNull(),
  kind: text('kind').notNull(), // text / subcategory
  query: text('query'),
  subcategoryId: text('subcategoryId'),
  cityId: text('cityId'),
  resultsCount: integer('resultsCount').notNull(),
  createdAt: ts('createdAt').notNull(),
}, (t) => ({
  byKind: index('SearchLog_kind_createdAt_idx').on(t.kind, t.createdAt),
}));

// Новое: счётчики для ограничения частоты запросов (раньше — в памяти сервера)
export const RateLimit = table('RateLimit', {
  key: text('key').primaryKey(),
  windowStart: integer('windowStart').notNull(),
  hits: integer('hits').notNull(),
});
