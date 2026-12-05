import {
	registerDecorator,
	type ValidationArguments,
	type ValidationOptions,
} from 'class-validator'

/** The value must be a later instant than the named sibling field. It passes when either one is missing or invalid. */
export const IsAfterField =
	(other: string, options?: ValidationOptions) => (object: object, propertyName: string) =>
		registerDecorator({
			name: 'isAfterField',
			target: object.constructor,
			propertyName,
			constraints: [other],
			options,
			validator: {
				validate: (value: unknown, args: ValidationArguments) => {
					const [name] = args.constraints as [string]
					const sibling = (args.object as Record<string, unknown>)[name]

					if (typeof value !== 'string' || typeof sibling !== 'string') return true

					const later = Date.parse(value)
					const earlier = Date.parse(sibling)

					return Number.isNaN(later) || Number.isNaN(earlier) || later > earlier
				},
				defaultMessage: (args: ValidationArguments) =>
					`${args.property} must be later than ${args.constraints[0]}`,
			},
		})
