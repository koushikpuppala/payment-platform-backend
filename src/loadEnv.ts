// Local development: read .env when it exists. Docker and CI pass real environment variables instead,
// and variables that are already set are never overwritten.
// This is imported first (by instrument.ts and main.ts), so every later module sees the settings.
try {
	process.loadEnvFile()
} catch {
	// No .env file: use the environment as it is.
}
