// Request limits per minute. The numbers come from environment variables that are read on each request, so
// they can be changed without a rebuild, which is also how the API tests lower them.
export const THROTTLE_TTL_MS = 60_000

export const perMinute = (envName: string, fallback: number) => () => {
	const value = Number(process.env[envName])

	return Number.isInteger(value) && value > 0 ? value : fallback
}
