/**
 * Turns the TRUST_PROXY setting into what Express expects: a boolean, a hop count or an address list.
 * Leave it unset when the app is not behind a proxy, so clients cannot fake their IP with a header.
 */
export const parseTrustProxy = (value?: string): boolean | number | string => {
	const text = value?.trim()

	if (!text || text === 'false') return false

	if (text === 'true') return true

	if (/^\d+$/.test(text)) return Number(text)

	return text
}
