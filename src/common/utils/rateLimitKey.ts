import { isIP } from 'node:net'

const GROUPS = 8

/**
 * The 8 numbers of an IPv6 address, or null when it cannot be read. Expands `::`, and turns a dotted IPv4 tail
 * (`::ffff:1.2.3.4`) into its two groups.
 */
const groupsOf = (address: string): number[] | null => {
	let text = address
	const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)

	if (tail) {
		const [, a = 0, b = 0, c = 0, d = 0] = tail.map(Number)

		text = `${text.slice(0, -tail[0].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
	}

	const [head = '', rest] = text.split('::')
	const left = head ? head.split(':') : []
	const right = rest ? rest.split(':') : []
	const missing = rest === undefined ? 0 : GROUPS - left.length - right.length
	const groups = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right].map(group =>
		Number.parseInt(group, 16),
	)

	return groups.length === GROUPS && groups.every(Number.isFinite) ? groups : null
}

/**
 * The key a rate limit counts an address under (spec 0005 AC-13). One network that owns a whole IPv6 /64 must
 * not get a fresh budget per address, so:
 * - any `%zone` is dropped;
 * - an IPv4 address stays as it is;
 * - an IPv4 mapped IPv6 address (`::ffff:1.2.3.4` and `::ffff:102:304` alike) becomes its IPv4 address;
 * - any other IPv6 address becomes its first four groups, lower case, without leading zeros, plus `::/64`;
 * - text that is not an address comes back unchanged.
 */
export const rateLimitKey = (ip: string): string => {
	const bare = ip.split('%')[0] ?? ''
	const version = isIP(bare)

	if (version === 4) return bare

	if (version !== 6) return ip

	const groups = groupsOf(bare)

	if (!groups) return ip

	const mapped = groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff

	if (mapped) {
		const [high = 0, low = 0] = groups.slice(6)

		return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
	}

	return `${groups
		.slice(0, 4)
		.map(group => group.toString(16))
		.join(':')}::/64`
}
