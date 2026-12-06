import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import {
	ArrayMaxSize,
	IsEnum,
	ArrayUnique,
	IsArray,
	IsEmail,
	IsString,
	IsUUID,
	MaxLength,
} from 'class-validator'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { normaliseEmail } from '../../../common/utils/normaliseEmail.js'
import { IsPasswordLength } from '../../../common/validators/passwordLength.validator.js'
import { UserStatus } from '../../../generated/prisma/client.js'

/** A staff or admin account as an admin sees it (the `ManagedUser` schema). Never carries a password. */
@ApiSchema({ name: 'ManagedUser' })
export class ManagedUserDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ format: 'email', example: 'sam@example.com' })
	email!: string

	@ApiProperty({ enum: ['staff', 'admin'], example: 'staff' })
	role!: string

	@ApiProperty({ enum: UserStatus, enumName: 'UserStatus' })
	status!: UserStatus

	@ApiProperty({
		type: 'array',
		items: { type: 'string', format: 'uuid' },
		description: 'The branches a staff user works in. Empty for an admin, who sees every branch.',
	})
	branchIds!: string[]

	@ApiDateTime()
	createdAt!: string
}

/** The body of `POST /api/v1/users`. */
@ApiSchema({ name: 'CreateUserRequest' })
export class CreateUserDto {
	@ApiProperty({ format: 'email', maxLength: 254, description: 'Trimmed and lowercased.' })
	@Transform(({ value }: TransformFnParams) =>
		typeof value === 'string' ? normaliseEmail(value) : value,
	)
	@IsString()
	@IsEmail()
	@MaxLength(254)
	email!: string

	@ApiProperty({
		type: 'string',
		format: 'password',
		minLength: 12,
		maxLength: 128,
		description:
			'The initial password. 12 to 128 characters, counted as Unicode code points. Never returned.',
	})
	@IsString()
	@IsPasswordLength(12, 128)
	password!: string

	@ApiProperty({
		type: 'string',
		example: 'staff',
		description: '`staff` or `admin`. Any other value answers 422 ROLE_NOT_ALLOWED.',
	})
	@IsString()
	role!: string

	@ApiProperty({
		type: 'array',
		items: { type: 'string', format: 'uuid' },
		description: 'Required (at least one) for staff, empty for an admin.',
	})
	@IsArray()
	@ArrayMaxSize(50)
	@ArrayUnique()
	@IsUUID('all', { each: true })
	branchIds!: string[]
}

/** The body of `PUT /api/v1/users/:id/branches`. */
@ApiSchema({ name: 'ReplaceUserBranchesRequest' })
export class ReplaceUserBranchesDto {
	@ApiProperty({
		type: 'array',
		items: { type: 'string', format: 'uuid' },
		description: 'The whole new set, at least one. Branches not listed are removed.',
	})
	@IsArray()
	@ArrayMaxSize(50)
	@ArrayUnique()
	@IsUUID('all', { each: true })
	branchIds!: string[]
}

/** The body of `PATCH /api/v1/users/:id/status`. */
@ApiSchema({ name: 'UpdateUserStatusRequest' })
export class UpdateUserStatusDto {
	@ApiProperty({ enum: UserStatus, enumName: 'UserStatus' })
	@IsEnum(UserStatus)
	status!: UserStatus
}
