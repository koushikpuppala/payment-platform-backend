import { SetMetadata } from '@nestjs/common'

export const IS_PUBLIC_KEY = 'isPublic'

/** Marks a route (or a whole controller) as open: the API key guard lets it through. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true)
