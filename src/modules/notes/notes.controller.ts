import {
	Body,
	Controller,
	Delete,
	Get,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Query,
} from '@nestjs/common'
import { Message } from '../../common/decorators/message.decorator.js'
import { CreateNoteDto } from './dto/createNote.dto.js'
import { ListNotesQueryDto } from './dto/listNotesQuery.dto.js'
import { UpdateNoteDto } from './dto/updateNote.dto.js'
import { NotesService } from './notes.service.js'

/** The HTTP layer: read the request, call the service, return data. Routes are under /api/v1/notes. */
@Controller('notes')
export class NotesController {
	constructor(private readonly notes: NotesService) {}

	@Get()
	@Message('Notes fetched successfully.')
	list(@Query() query: ListNotesQueryDto) {
		return this.notes.list(query)
	}

	@Get(':id')
	@Message('Note fetched successfully.')
	get(@Param('id', ParseUUIDPipe) id: string) {
		return this.notes.get(id)
	}

	@Post()
	@Message('Note created successfully.')
	create(@Body() dto: CreateNoteDto) {
		return this.notes.create(dto)
	}

	@Patch(':id')
	@Message('Note updated successfully.')
	update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateNoteDto) {
		return this.notes.update(id, dto)
	}

	@Delete(':id')
	@Message('Note deleted successfully.')
	remove(@Param('id', ParseUUIDPipe) id: string) {
		return this.notes.remove(id)
	}
}
