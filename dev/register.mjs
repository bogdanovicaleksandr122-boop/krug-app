// Подключает локальную «копию» платформы Telegram Serverless: модули проекта
// импортируют 'sdk', 'sdk/db' и т.п. — здесь эти имена ведут в dev/sdk/.
// Только для проверок на компьютере разработчика, на платформу не попадает.
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
