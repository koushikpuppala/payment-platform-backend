import { Module } from '@nestjs/common'
import { CommonModule } from './common/common.module.js'
import { LoggerModule } from './common/logger/logger.module.js'
import { ConfigModule } from './config/config.module.js'
import { DatabaseModule } from './database/database.module.js'
import { AdminModule } from './modules/admin/admin.module.js'
import { AuditLogModule } from './modules/auditLog/auditLog.module.js'
import { AuthModule } from './modules/auth/auth.module.js'
import { BranchModule } from './modules/branches/branch.module.js'
import { HealthModule } from './modules/health/health.module.js'
import { GatewaysModule } from './modules/gateways/gateways.module.js'
import { InvoiceModule } from './modules/invoices/invoice.module.js'
import { OutboxModule } from './modules/outbox/outbox.module.js'
import { PaymentModule } from './modules/payments/payment.module.js'
import { InstallationJobModule } from './modules/installationJobs/installationJob.module.js'
import { RefundModule } from './modules/refunds/refund.module.js'
import { UserModule } from './modules/users/user.module.js'
import { WebhookModule } from './modules/webhooks/webhook.module.js'
import { RedisModule } from './redis/redis.module.js'

@Module({
	imports: [
		// Infrastructure: settings, logging, PostgreSQL, Redis and the shared request plumbing.
		ConfigModule,
		LoggerModule,
		DatabaseModule,
		RedisModule,
		CommonModule,
		// Features.
		HealthModule,
		AuditLogModule,
		AuthModule,
		InvoiceModule,
		GatewaysModule,
		PaymentModule,
		WebhookModule,
		BranchModule,
		OutboxModule,
		RefundModule,
		InstallationJobModule,
		AdminModule,
		UserModule,
	],
})
export class AppModule {}
