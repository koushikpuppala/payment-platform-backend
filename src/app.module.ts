import { Module } from '@nestjs/common'
import { CommonModule } from './common/common.module.js'
import { LoggerModule } from './common/logger/logger.module.js'
import { ConfigModule } from './config/config.module.js'
import { DatabaseModule } from './database/database.module.js'
import { AuditLogModule } from './modules/auditLog/auditLog.module.js'
import { HealthModule } from './modules/health/health.module.js'
import { NotesModule } from './modules/notes/notes.module.js'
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
		NotesModule,
	],
})
export class AppModule {}
