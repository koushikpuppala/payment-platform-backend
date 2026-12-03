import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { Configuration } from '../../config/configuration.js'

/**
 * Example file storage that keeps files on local disk under STORAGE_DIR.
 * In production swap the body of these four methods for S3, GCS or similar and keep the signatures,
 * so the rest of the app does not change.
 */
@Injectable()
export class StorageService {
	private readonly root: string

	constructor(config: Configuration) {
		this.root = resolve(config.storageDir)
	}

	async save(key: string, data: Buffer | string): Promise<string> {
		const target = this.pathFor(key)

		await mkdir(dirname(target), { recursive: true })
		await writeFile(target, data)

		return key
	}

	async read(key: string): Promise<Buffer> {
		try {
			return await readFile(this.pathFor(key))
		} catch (error) {
			if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
				throw new NotFoundException('File not found.')

			throw error
		}
	}

	async exists(key: string): Promise<boolean> {
		return access(this.pathFor(key)).then(
			() => true,
			() => false,
		)
	}

	async remove(key: string): Promise<void> {
		await rm(this.pathFor(key), { force: true })
	}

	// Refuses keys such as `../secrets`, which would reach outside the storage folder.
	private pathFor(key: string): string {
		const target = resolve(this.root, key)

		if (!target.startsWith(this.root + sep)) throw new BadRequestException('Invalid storage key.')

		return target
	}
}
