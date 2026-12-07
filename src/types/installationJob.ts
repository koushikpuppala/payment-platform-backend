import type { ErrorCode } from './errors.js'
import type { JobEvidence, JobMaterial, JobSubmission } from '../generated/prisma/client.js'

/** What an office user decides about a held submission. */
export type SubmissionDecision = 'accept' | 'reject'

/** Why a submission cannot be applied to its job: it is kept for review with this reason. */
export type SubmissionHold = {
	code: Extract<ErrorCode, 'JOB_CHANGED' | 'JOB_ALREADY_COMPLETED'>
	reason: string
}

/** The outcome of one completion attempt: the stored answer of an earlier request, or a new submission. */
export type SubmissionDecided =
	| { replay: JobSubmission; submission?: undefined; held?: undefined }
	| { replay?: undefined; submission: JobSubmission; held: SubmissionHold | null }

/** A submission with the devices, materials and evidence it reports. */
export type SubmissionRow = JobSubmission & { materials: JobMaterial[]; evidence: JobEvidence[] }
