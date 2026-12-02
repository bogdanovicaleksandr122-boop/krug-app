// Единственная функция, которую вызывает мини-приложение (кроме админки):
// Telegram.WebApp.Serverless.call('app', { method, path, body }).
// Внутри — те же адреса, что были на Railway (lib/routes/app.js).
import { dispatch } from '../lib/router.js';
import { router } from '../lib/routes/app.js';
import { requireFreshUser } from '../lib/access.js';
import { checkLimit } from '../lib/rateLimit.js';
import { touchUser } from '../lib/users.js';

export default async function (input, ctx) {
  return dispatch(router, input, ctx, async (req, route) => {
    if (!route.opts.auth) return;
    requireFreshUser(req);
    if (route.opts.limit) await checkLimit(route.opts.limit, req.user.id);
    req.isNewUser = await touchUser(req.user);
  });
}
