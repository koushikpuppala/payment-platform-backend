import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import type { Configuration } from '../../config/configuration.js'
import { StorageService } from './storage.service.js'

describe('StorageService', () => {
	let dir: string
	let storage: StorageService

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'storage-'))
		storage = new StorageService({ storageDir: dir } as Configuration)
	})

	afterEach(() => rm(dir, { recursive: true, force: true }))

	it('saves, reads and removes a file', async () => {
		await storage.save('notes/a.txt', 'hello')

		expect(await storage.exists('notes/a.txt')).toBe(true)
		expect((await storage.read('notes/a.txt')).toString()).toBe('hello')

		await storage.remove('notes/a.txt')

		expect(await storage.exists('notes/a.txt')).toBe(false)
	})

	it('answers 404 for a missing file', async () => {
		await expect(storage.read('missing.txt')).rejects.toBeInstanceOf(NotFoundException)
	})

	it('refuses keys that climb out of the folder', async () => {
		await expect(storage.save('../escape.txt', 'x')).rejects.toBeInstanceOf(BadRequestException)
	})
})
