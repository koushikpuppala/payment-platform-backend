import { Inject, Injectable } from '@nestjs/common'
import { LoggerService } from '../../common/logger/logger.service.js'
import { Configuration } from '../../config/configuration.js'
import type { MailMessage, MailTransport } from '../../types/mail.js'
import { MAIL_TRANSPORT } from './mail.constants.js'

const CONTEXT = 'MailService'

/**
 * Sends the two account mails (spec 0007 child 0002). A caller does not wait for it: it never throws, a failed send is
 * logged with an outcome code and the user id (never the address), and the customer simply asks again. The outbox
 * (row 18) later adds retries behind these same methods.
 */
@Injectable()
export class MailService {
	constructor(
		@Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
		private readonly config: Configuration,
		private readonly logger: LoggerService,
	) {}

	sendVerification(to: string, token: string, userId: string): Promise<void> {
		const link = `${this.config.appBaseUrl}/verify-email?token=${encodeURIComponent(token)}`

		return this.send(userId, 'verification', {
			to,
			subject: 'Verify your email address',
			text: `Verify your email address by opening this link and pressing the button:\n\n${link}\n\nThe link works once and expires in ${this.config.verifyTokenTtlHours} hours. If you did not create an account, ignore this mail.`,
			html: `<p>Verify your email address by opening this link and pressing the button:</p><p><a href="${link}">${link}</a></p><p>The link works once and expires in ${this.config.verifyTokenTtlHours} hours. If you did not create an account, ignore this mail.</p>`,
		})
	}

	sendPasswordReset(to: string, token: string, userId: string): Promise<void> {
		const link = `${this.config.appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`

		return this.send(userId, 'password_reset', {
			to,
			subject: 'Reset your password',
			text: `Choose a new password by opening this link:\n\n${link}\n\nThe link works once and expires in ${this.config.resetTokenTtlMinutes} minutes. If you did not ask for this, ignore this mail: your password has not changed.`,
			html: `<p>Choose a new password by opening this link:</p><p><a href="${link}">${link}</a></p><p>The link works once and expires in ${this.config.resetTokenTtlMinutes} minutes. If you did not ask for this, ignore this mail: your password has not changed.</p>`,
		})
	}

	private async send(
		userId: string,
		kind: string,
		message: Omit<MailMessage, 'from'>,
	): Promise<void> {
		try {
			await this.transport.sendMail({ from: this.config.mailFrom, ...message })
			this.logger.info('Mail outcome', CONTEXT, { outcome: 'mail_sent', kind, userId })
		} catch {
			// No error text: a transport error can carry the address.
			this.logger.warn('Mail outcome', CONTEXT, { outcome: 'mail_send_failed', kind, userId })
		}
	}
}
