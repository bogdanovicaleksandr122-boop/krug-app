const MAP = { sdk: 'index.mjs', 'sdk/db': 'db.mjs', 'sdk/api': 'api.mjs', 'sdk/fetch': 'fetch.mjs' };
export async function resolve(specifier, context, next) {
  if (MAP[specifier]) return { url: new URL('./sdk/' + MAP[specifier], import.meta.url).href, shortCircuit: true };
  // В проверках подставляем тестовые «секреты» вместо пустого tgcloud/lib/private.js
  if (process.env.KRUG_TEST_PRIVATE && specifier === './private.js' && context.parentURL && context.parentURL.endsWith('/tgcloud/lib/config.js')) {
    return { url: new URL('./private.test.mjs', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
