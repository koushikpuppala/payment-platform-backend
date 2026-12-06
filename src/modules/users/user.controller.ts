import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { QueryUserDto } from './dto/queryUser.dto.js'
import { CreateUserDto, ManagedUserDto, ReplaceUserBranchesDto } from './dto/user.dto.js'
import { UserService } from './user.service.js'

/** Staff and admin account management, for admins only (`users.manage`). Public sign up makes customers only. */
@Controller('users')
@ApiTags('Users')
export class UserController {
	constructor(private readonly users: UserService) {}

	@Post()
	@RequirePermission('users.manage')
	@Message('User created successfully.')
	@ApiOperation({
		summary: 'Create a staff or admin user',
		description:
			'The admin sets the initial password. A staff user needs at least one active branch, an admin takes none. The password is never returned.',
	})
	@ApiEnvelope(ManagedUserDto, 201)
	@ApiStandardErrors()
	create(@Body() dto: CreateUserDto) {
		return this.users.create(dto)
	}

	@Get()
	@RequirePermission('users.manage')
	@Message('Users fetched successfully.')
	@ApiOperation({ summary: 'List staff and admin users', description: 'Filter with `role`.' })
	@ApiPaginatedEnvelope(ManagedUserDto)
	@ApiStandardErrors()
	list(@Query() query: QueryUserDto) {
		return this.users.list(query)
	}

	@Put(':id/branches')
	@RequirePermission('users.manage')
	@Message('Branches updated successfully.')
	@ApiOperation({
		summary: "Replace a staff user's branches",
		description:
			"The whole new set, in one transaction. It applies on the staff user's next request. An admin or a customer answers 422.",
	})
	@ApiEnvelope(ManagedUserDto)
	@ApiStandardErrors()
	replaceBranches(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() dto: ReplaceUserBranchesDto,
	) {
		return this.users.replaceBranches(id, dto)
	}
}
