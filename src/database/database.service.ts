import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { PrismaPg } from '@prisma/adapter-pg'
import { Configuration } from '../config/configuration.js'
import { PrismaClient } from '../generated/prisma/client.js'

/**
 * The Prisma client as a Nest provider. Inject it where you need the database:
 *   constructor(private readonly db: DatabaseService) {}
 *   this.db.note.findMany()
 * Prisma 7 talks to PostgreSQL through a driver adapter (`@prisma/adapter-pg`).
 */
@Injectable()
export class DatabaseService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
	constructor(config: Configuration) {
		super({
			adapter: new PrismaPg({ connectionString: config.databaseUrl }),
			errorFormat: config.production ? 'minimal' : 'pretty',
		})
	}

	async onModuleInit() {
		await this.$connect()
	}

	async onModuleDestroy() {
		await this.$disconnect()
	}
}
