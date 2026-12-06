/** One mail to send. */
export type MailMessage = {
	from: string
	to: string
	subject: string
	text: string
	html: string
}

/** The one thing `MailService` needs from a transport: nodemailer in the app, a capture list in the tests. */
export type MailTransport = {
	sendMail(message: MailMessage): Promise<unknown>
}
