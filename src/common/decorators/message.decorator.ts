import { SetMetadata } from '@nestjs/common'

export const RESPONSE_MESSAGE_KEY = 'response:message'

/** Sets the `message` of a successful response: `@Message('Note created successfully.')`. */
export const Message = (message: string) => SetMetadata(RESPONSE_MESSAGE_KEY, message)
