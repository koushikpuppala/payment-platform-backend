import { toMoney } from '../../common/utils/money.js'
import type { Payment, PaymentAttempt } from '../../generated/prisma/client.js'
import type { CheckoutData } from '../../types/payment.js'
import type { PaymentDto } from './dto/createPayment.dto.js'

const isCheckoutData = (value: unknown): value is CheckoutData =>
	typeof value === 'object' &&
	value !== null &&
	typeof (value as CheckoutData).url === 'string' &&
	typeof (value as CheckoutData).expiresAt === 'string'

/** The hosted page address, or null when the attempt has none or its page has passed its expiry. */
export const openCheckoutUrl = (attempt: PaymentAttempt, now: Date): string | null => {
	if (!isCheckoutData(attempt.checkoutData)) return null

	return new Date(attempt.checkoutData.expiresAt).getTime() > now.getTime()
		? attempt.checkoutData.url
		: null
}

/** Row to answer shape, field by field. */
export const toPaymentDto = (payment: Payment, attempt: PaymentAttempt, now: Date): PaymentDto => ({
	paymentId: payment.id,
	status: payment.status,
	amount: toMoney(payment.amountMinor, payment.currency),
	checkoutUrl: attempt.status === 'PENDING' ? openCheckoutUrl(attempt, now) : null,
})
