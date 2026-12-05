import './instrument.js'
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module.js'
import { configureApp } from './bootstrap.js'
import { LoggerService } from './common/logger/logger.service.js'
import { Configuration } from './config/configuration.js'

const bootstrap = async () => {
	// bufferLogs holds Nest's startup messages until our logger is ready, so all of them use one format.
	const app = await NestFactory.create(AppModule, {
		bufferLogs: true,
		// Keeps the exact request bytes in `req.rawBody`. Webhook signatures are checked against them.
		rawBody: true,
	})
	const logger = app.get(LoggerService)

	app.useLogger(logger)
	configureApp(app)

	const { port, production, swaggerEnabled } = app.get(Configuration)

	if (production && swaggerEnabled)
		logger.warn('SWAGGER_ENABLED is true in production: /api/docs maps every route', 'Bootstrap')

	await app.listen(port)

	logger.info(`Listening on http://localhost:${port}/api`, 'Bootstrap')
}

await bootstrap()
