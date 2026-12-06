import { hash, verify, type Algorithm } from '@node-rs/argon2'
import { Injectable } from '@nestjs/common'

// `Algorithm` is a `const enum` in the package typings, which a per file compiler cannot inline, so the number
// is written here. 2 is Argon2id, and a unit test checks the stored hash says `$argon2id$`.
const ARGON2ID = 2 as Algorithm

// OWASP minimum for Argon2id: 19 MiB of memory, 2 passes, 1 lane (spec 0005 AC-5).
const COST = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

// A real Argon2id hash of a random string nobody knows, made with the same cost as `COST`. An unknown email is
// checked against it, so a wrong email and a wrong password take about the same time (AC-4).
const DUMMY_HASH =
	'$argon2id$v=19$m=19456,t=2,p=1$nm1foHbWHnF9F4CGnVtyZA$Su2hHl05Dolj5bvNWfMj1Csz1aTle5QL8Wx/ZLkZ3yg'

/**
 * Passwords. Normalised to NFKC (so the same text typed on two keyboards matches), then hashed with Argon2id.
 * The length rules run before this, on the raw input (see `IsPasswordLength`).
 */
@Injectable()
export class PasswordService {
	hash(password: string): Promise<string> {
		return hash(password.normalize('NFKC'), COST)
	}

	/** True when the password matches the stored hash. A damaged hash is a mismatch, never an error. */
	async verify(storedHash: string, password: string): Promise<boolean> {
		try {
			return await verify(storedHash, password.normalize('NFKC'))
		} catch {
			return false
		}
	}

	/** Runs one verification that can never succeed, to spend the same time as a real check. */
	async verifyDummy(password: string): Promise<false> {
		await this.verify(DUMMY_HASH, password)

		return false
	}
}
