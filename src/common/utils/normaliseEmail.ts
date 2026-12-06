/** The one spelling of an email that is stored and compared: trimmed and lowercase (`users.email` has a CHECK). */
export const normaliseEmail = (email: string): string => email.trim().toLowerCase()
