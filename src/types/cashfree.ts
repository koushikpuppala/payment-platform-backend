/** The part of a Cashfree payment link, as the API and the webhook show it. Anything else is ignored. */
export type CashfreeLink = {
	link_id?: string
	link_url?: string
	link_status?: string
	link_amount?: number | string
	link_amount_paid?: number | string
	link_currency?: string
	link_expiry_time?: string
	link_notes?: { attempt_id?: string; payment_id?: string; invoice_id?: string }
}

/** A Cashfree webhook body. */
export type CashfreeWebhookBody = {
	type?: string
	event_time?: string
	data?: CashfreeLink & {
		refund?: {
			refund_id?: string
			cf_refund_id?: string | number
			refund_status?: string
			refund_amount?: number | string
			refund_currency?: string
		}
	}
}

/** What one call to Cashfree answered: the link, or a plain refusal (never the raw body). */
export type CashfreeAnswer = { ok: true; body: CashfreeLink } | { ok: false }
