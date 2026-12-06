import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { BranchService } from './branch.service.js'
import { BranchDto, CreateBranchDto, UpdateBranchDto } from './dto/branch.dto.js'
import { QueryBranchDto } from './dto/queryBranch.dto.js'

/** Branch management, for admins only (`branches.manage`). */
@Controller('branches')
@ApiTags('Branches')
export class BranchController {
	constructor(private readonly branches: BranchService) {}

	@Post()
	@RequirePermission('branches.manage')
	@Message('Branch created successfully.')
	@ApiOperation({
		summary: 'Create a branch',
		description: 'The code is unique, 2 to 16 characters of A-Z, 0-9 and _, and never changes.',
	})
	@ApiEnvelope(BranchDto, 201)
	@ApiStandardErrors()
	create(@Body() dto: CreateBranchDto) {
		return this.branches.create(dto)
	}

	@Get()
	@RequirePermission('branches.manage')
	@Message('Branches fetched successfully.')
	@ApiOperation({ summary: 'List branches', description: 'Filter with `active`.' })
	@ApiPaginatedEnvelope(BranchDto)
	@ApiStandardErrors()
	list(@Query() query: QueryBranchDto) {
		return this.branches.list(query)
	}

	@Patch(':id')
	@RequirePermission('branches.manage')
	@Message('Branch updated successfully.')
	@ApiOperation({
		summary: 'Rename or deactivate a branch',
		description:
			'Only `name` and `active` change. Deactivating stops new assignments and leaves existing assignments and records visible.',
	})
	@ApiEnvelope(BranchDto)
	@ApiStandardErrors()
	update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateBranchDto) {
		return this.branches.update(id, dto)
	}
}
