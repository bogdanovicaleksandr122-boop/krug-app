// Начальный каталог (категории, подкатегории, города) — тот же, что был на Railway.
// Загружается один раз, если в базе ещё нет ни одной категории (новая установка).
// При переезде со старого сервера всё равно перезаписывается данными из бэкапа.
import { db } from 'sdk';
import { Category, Subcategory, City } from '../schema.js';

export const CITIES = [
  { id: 'sofia', label: 'София', isDefault: true, sortOrder: 0 },
  { id: 'plovdiv', label: 'Пловдив', sortOrder: 1 },
  { id: 'varna', label: 'Варна', sortOrder: 2 },
  { id: 'burgas', label: 'Бургас', sortOrder: 3 },
  { id: 'ruse', label: 'Русе', sortOrder: 4 },
  { id: 'stara-zagora', label: 'Стара Загора', sortOrder: 5 },
  { id: 'pleven', label: 'Плевен', sortOrder: 6 },
  { id: 'sliven', label: 'Сливен', sortOrder: 7 },
  { id: 'dobrich', label: 'Добрич', sortOrder: 8 },
  { id: 'shumen', label: 'Шумен', sortOrder: 9 },
];

export const CATEGORIES = [
  { id: 'beauty', label: 'Красота и уход', icon: 'sparkle', subcats: [
    { id: 'salons', label: 'Салоны красоты' }, { id: 'nails', label: 'Маникюр/педикюр' }, { id: 'hair', label: 'Парикмахер/Барбер' },
    { id: 'cosmetology', label: 'Косметология' }, { id: 'brows', label: 'Брови/Ресницы/Макияж' }, { id: 'massage', label: 'Массаж' }, { id: 'tattoo', label: 'Тату' },
  ]},
  { id: 'repair', label: 'Бытовые услуги и ремонт', icon: 'gear', subcats: [
    { id: 'plumber', label: 'Сантехник' }, { id: 'electrician', label: 'Электрик' }, { id: 'cleaning', label: 'Уборка' },
    { id: 'renovation', label: 'Ремонт квартир' }, { id: 'furniture', label: 'Сборка мебели' }, { id: 'appliances', label: 'Ремонт техники' },
  ]},
  { id: 'legal', label: 'Юридические услуги', icon: 'doc', subcats: [
    { id: 'immigration', label: 'Иммиграционные вопросы' }, { id: 'labor', label: 'Трудовое право' },
    { id: 'business-reg', label: 'Открытие бизнеса' }, { id: 'realestate-law', label: 'Сделки с недвижимостью' }, { id: 'family', label: 'Семейное право' },
  ]},
  { id: 'education', label: 'Курсы и школы', icon: 'cap', subcats: [
    { id: 'language', label: 'Языковые курсы' }, { id: 'driving', label: 'Автошкола' }, { id: 'tutors', label: 'Репетиторы' }, { id: 'online', label: 'Онлайн-курсы' },
  ]},
  { id: 'food', label: 'Еда, доставка', icon: 'cup', subcats: [
    { id: 'delivery', label: 'Доставка еды' }, { id: 'catering', label: 'Кейтеринг' }, { id: 'homemade', label: 'Домашняя выпечка' }, { id: 'restaurants', label: 'Рестораны «своих»' },
  ]},
  { id: 'auto', label: 'Авто и обслуживание', icon: 'car', subcats: [
    { id: 'mechanic', label: 'Автомеханик' }, { id: 'carwash', label: 'Автомойка' }, { id: 'tires', label: 'Шиномонтаж' }, { id: 'rental', label: 'Прокат авто' },
  ]},
  { id: 'moving', label: 'Аренда и переезд', icon: 'box', subcats: [
    { id: 'rent', label: 'Аренда жилья' }, { id: 'movers', label: 'Помощь с переездом' }, { id: 'cargo', label: 'Грузоперевозки' }, { id: 'storage', label: 'Хранение вещей' },
  ]},
  { id: 'events', label: 'События и сообщества', icon: 'users', subcats: [
    { id: 'organizers', label: 'Организация мероприятий' }, { id: 'communities', label: 'Локальные сообщества' }, { id: 'photo', label: 'Фото/видеосъёмка' },
  ]},
  { id: 'sport', label: 'Спорт и фитнес', icon: 'dumbbell', subcats: [
    { id: 'gyms', label: 'Тренажёрные залы' }, { id: 'personal', label: 'Персональные тренировки' }, { id: 'yoga', label: 'Йога' }, { id: 'dance', label: 'Танцы' },
  ]},
  { id: 'kids', label: 'Для детей', icon: 'smiley', subcats: [
    { id: 'nanny', label: 'Няни' }, { id: 'kindergarten', label: 'Сады и кружки' }, { id: 'parties', label: 'Детские праздники' },
  ]},
  { id: 'pets', label: 'Для животных', icon: 'paw', subcats: [
    { id: 'vet', label: 'Ветеринары' }, { id: 'grooming', label: 'Груминг' }, { id: 'sitting', label: 'Передержка/выгул' },
  ]},
  { id: 'business', label: 'Для бизнеса', icon: 'building', subcats: [
    { id: 'accounting', label: 'Бухгалтерия' }, { id: 'marketing', label: 'Маркетинг' }, { id: 'it', label: 'IT-услуги' }, { id: 'translation', label: 'Перевод документов' },
  ]},
  { id: 'jobs', label: 'Работа', icon: 'briefcase', subcats: [
    { id: 'vacancies', label: 'Поиск вакансий' }, { id: 'resume', label: 'Резюме и собеседования' }, { id: 'employment', label: 'Помощь с трудоустройством' },
  ]},
  { id: 'gifts', label: 'Праздники и подарки', icon: 'gift', subcats: [
    { id: 'flowers', label: 'Цветы и подарки' }, { id: 'confectioners', label: 'Кондитеры' }, { id: 'decor', label: 'Праздничное оформление' },
  ]},
];

export async function seedIfEmpty() {
  if (await db.$count(Category) > 0) return false;
  for (const city of CITIES) {
    await db.insert(City).values({ country: 'Bulgaria', isDefault: false, ...city }).onConflictDoNothing({ target: City.id }).run();
  }
  for (const [i, cat] of CATEGORIES.entries()) {
    const { subcats, ...catData } = cat;
    await db.insert(Category).values({ sortOrder: i, ...catData }).onConflictDoNothing({ target: Category.id }).run();
    for (const [j, sub] of subcats.entries()) {
      await db.insert(Subcategory).values({ sortOrder: j, ...sub, categoryId: cat.id }).onConflictDoNothing({ target: Subcategory.id }).run();
    }
  }
  return true;
}
