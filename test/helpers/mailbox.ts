import type { MailMessage, MailTransport } from '../../src/types/mail.js'

/**
 * A mail transport that keeps every message in memory, so no test sends real mail and a test can read the token a
 * customer would get in their inbox (spec 0007 child 0002 AC-12). Mail is sent without waiting, so `next` polls.
 */
export class Mailbox implements MailTransport {
	readonly sent: MailMessage[] = []

	async sendMail(message: MailMessage): Promise<void> {
		this.sent.push(message)
	}

	/** Messages to one address, oldest first. */
	to(address: string): MailMessage[] {
		return this.sent.filter(message => message.to === address)
	}

	/** Waits until `count` messages to an address exist, then returns the newest. */
	async next(address: string, count = 1, timeoutMs = 3000): Promise<MailMessage> {
		const deadline = Date.now() + timeoutMs

		while (this.to(address).length < count) {
			if (Date.now() > deadline) throw new Error(`No mail number ${count} for ${address} arrived`)

			await new Promise(resolve => setTimeout(resolve, 20))
		}

		return this.to(address)[count - 1] as MailMessage
	}

	/** The token in the link of a message: `...?token=<value>`. */
	static tokenOf(message: MailMessage): string {
		const match = /[?&]token=([A-Za-z0-9_%-]+)/.exec(message.text)

		if (!match?.[1]) throw new Error('No token link in the mail')

		return decodeURIComponent(match[1])
	}
}
