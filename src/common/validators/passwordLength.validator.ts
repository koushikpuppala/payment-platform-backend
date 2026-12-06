import { registerDecorator, type ValidationOptions } from 'class-validator'

/**
 * How many characters a person sees: Unicode code points, not bytes or UTF-16 units. One emoji is one character
 * here and in the Next app, which counts the same way (spec 0005 AC-1).
 */
export const codePointLength = (value: string): number => [...value].length

/**
 * A password length rule on the raw input (before any trimming or NFKC normalisation).
 * Register uses 12 to 128, sign in uses 1 to 128 (the minimum is a register rule only).
 */
export const IsPasswordLength =
	(min: number, max: number, options?: ValidationOptions) =>
	(object: object, propertyName: string) =>
		registerDecorator({
			name: 'isPasswordLength',
			target: object.constructor,
			propertyName,
			constraints: [min, max],
			options: {
				message: `$property must be between ${min} and ${max} characters`,
				...options,
			},
			validator: {
				validate: (value: unknown) =>
					typeof value === 'string' &&
					codePointLength(value) >= min &&
					codePointLength(value) <= max,
			},
		})
