// Цены PRO/буста — редактируются в админке, хранятся в AppSetting.
import { getSettings, setSetting } from './settings.js';

export const DEFAULT_PRICES = { pro_price: 500, boost_price_7: 200, boost_price_30: 600 };
const PRICE_KEYS = Object.keys(DEFAULT_PRICES);

export async function getPrices() {
  const saved = await getSettings(PRICE_KEYS);
  const out = {};
  for (const key of PRICE_KEYS) out[key] = Number(saved[key]) || DEFAULT_PRICES[key];
  return out;
}

export async function setPrices(newPrices) {
  for (const key of PRICE_KEYS) {
    if (key in newPrices) await setSetting(key, Math.max(1, Math.round(Number(newPrices[key]))));
  }
}
