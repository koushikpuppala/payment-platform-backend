import { Module } from '@nestjs/common'
import { createTransport } from 'nodemailer'
import { Configuration } from '../../config/configuration.js'
import type { MailTransport } from '../../types/mail.js'
import { MAIL_TRANSPORT } from './mail.constants.js'
import { MailService } from './mail.service.js'

@Module({
	providers: [
		{
			provide: MAIL_TRANSPORT,
			inject: [Configuration],
			useFactory: (config: Configuration): MailTransport =>
				createTransport({
					host: config.smtpHost,
					port: config.smtpPort,
					secure: config.smtpSecure,
					auth:
						config.smtpUser && config.smtpPassword
							? { user: config.smtpUser, pass: config.smtpPassword }
							: undefined,
				}),
		},
		MailService,
	],
	exports: [MailService],
})
export class MailModule {}
