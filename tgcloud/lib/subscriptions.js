// Отмена подписки PRO (например, анкету удалили), чтобы звёзды больше не списывались.
import { db, api } from 'sdk';
import { and, eq, desc } from 'sdk/db';
import { Payment } from '../schema.js';

export async function cancelByCharge(telegramUserId, chargeId) {
  try {
    await api.editUserStarSubscription({
      user_id: Number(telegramUserId),
      telegram_payment_charge_id: chargeId,
      is_canceled: true,
    });
    return true;
  } catch (e) {
    console.error('editUserStarSubscription отклонён:', e && e.description);
    return false;
  }
}

export async function cancelProSubscription(specialistId) {
  try {
    // Подписка определяется первым платежом (не продлением)
    const first = await db.select().from(Payment)
      .where(and(eq(Payment.specialistId, specialistId), eq(Payment.type, 'pro'),
        eq(Payment.isSubscription, true), eq(Payment.isRenewal, false)))
      .orderBy(desc(Payment.createdAt)).get();
    if (!first || !first.telegramUserId || !first.telegramPaymentChargeId) return false;
    return await cancelByCharge(first.telegramUserId, first.telegramPaymentChargeId);
  } catch (e) {
    console.error('Не удалось отменить подписку PRO', e);
    return false;
  }
}
