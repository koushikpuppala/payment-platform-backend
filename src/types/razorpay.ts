/** The part of a Razorpay payment link webhook the backend reads. Anything else in the body is ignored. */
export type RazorpayWebhookBody = {
	event: string
	created_at?: number
	payload?: {
		refund?: {
			entity?: {
				id?: string
				amount?: number
				currency?: string
				status?: string
				notes?: { refund_id?: string }
			}
		}
		payment_link?: {
			entity?: {
				id?: string
				status?: string
				amount?: number
				amount_paid?: number
				currency?: string
				notes?: { attempt_id?: string; payment_id?: string; invoice_id?: string }
			}
		}
	}
}
