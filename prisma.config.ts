import { defineConfig } from 'prisma/config'

// Prisma 7 does not read .env files by itself, so load one when it exists (local development).
// In Docker and CI the variables come from the environment instead.
try {
	process.loadEnvFile('.env')
} catch {
	// No .env file: use the environment as it is.
}

// `prisma generate` never connects, so it works without a database (Docker and CI build steps).
// Commands that do connect (migrate, studio, seed) fail with a clear "can't reach database" error.
const databaseUrl =
	process.env.DATABASE_URL ?? 'postgresql://unset:unset@localhost:5432/DATABASE_URL_is_not_set'

export default defineConfig({
	// A folder: Prisma reads prisma/schema.prisma and every file in prisma/schema/.
	schema: 'prisma',
	migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
	datasource: { url: databaseUrl },
})
