/**
 * Sets environment variables for one test file and puts them back afterwards. Settings are read when the
 * app starts, so call `set` before `createApp()`. Pass `undefined` to remove a variable.
 */
export const useEnv = () => {
	const original = new Map<string, string | undefined>()

	return {
		set: (values: Record<string, string | undefined>) => {
			for (const [key, value] of Object.entries(values)) {
				if (!original.has(key)) original.set(key, process.env[key])

				if (value === undefined) delete process.env[key]
				else process.env[key] = value
			}
		},
		restore: () => {
			for (const [key, value] of original) {
				if (value === undefined) delete process.env[key]
				else process.env[key] = value
			}

			original.clear()
		},
	}
}
