import { rateLimitKey } from './rateLimitKey.js'

// covers: spec 0005 AC-13 (one network that owns a whole /64 cannot get a fresh budget per address)
describe('rateLimitKey', () => {
	describe('IPv4', () => {
		it.each(['198.51.100.7', '10.0.0.1', '0.0.0.0', '255.255.255.255'])('keeps %s as it is', ip => {
			expect(rateLimitKey(ip)).toBe(ip)
		})
	})

	describe('IPv4 mapped IPv6', () => {
		it.each([
			['::ffff:1.2.3.4', '1.2.3.4'],
			['::ffff:102:304', '1.2.3.4'],
			['::FFFF:102:304', '1.2.3.4'],
			['0:0:0:0:0:ffff:198.51.100.7', '198.51.100.7'],
			['::ffff:c633:6407', '198.51.100.7'],
			['::ffff:0:0', '0.0.0.0'],
		])('turns %s into %s, the same bucket as that IPv4 address', (ip, expected) => {
			expect(rateLimitKey(ip)).toBe(expected)
		})

		it('gives an IPv4 address and its mapped form the same key', () => {
			expect(rateLimitKey('::ffff:198.51.100.7')).toBe(rateLimitKey('198.51.100.7'))
		})
	})

	describe('other IPv6', () => {
		it.each([
			['2001:db8::1', '2001:db8:0:0::/64'],
			['2001:0db8:0:0:1::1', '2001:db8:0:0::/64'],
			['2001:DB8:0:0:ffff:ffff:ffff:ffff', '2001:db8:0:0::/64'],
			['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
			['2001:db8:abcd:12::', '2001:db8:abcd:12::/64'],
			['::1', '0:0:0:0::/64'],
			['::', '0:0:0:0::/64'],
			['fe80::1', 'fe80:0:0:0::/64'],
		])('turns %s into %s', (ip, expected) => {
			expect(rateLimitKey(ip)).toBe(expected)
		})

		it('gives two addresses of one /64 the same key, and two different /64 different keys', () => {
			expect(rateLimitKey('2001:db8:1:2::a')).toBe(rateLimitKey('2001:db8:1:2:dead:beef:0:1'))
			expect(rateLimitKey('2001:db8:1:2::a')).not.toBe(rateLimitKey('2001:db8:1:3::a'))
		})

		it('does not treat a mapped looking address with a different prefix as IPv4', () => {
			expect(rateLimitKey('64:ff9b::1.2.3.4')).toBe('64:ff9b:0:0::/64')
			expect(rateLimitKey('1::ffff:1.2.3.4')).toBe('1:0:0:0::/64')
		})
	})

	describe('zones', () => {
		it.each([
			['fe80::1%eth0', 'fe80:0:0:0::/64'],
			['fe80::1%1', 'fe80:0:0:0::/64'],
			['198.51.100.7%eth0', '198.51.100.7'],
		])('drops the zone of %s', (ip, expected) => {
			expect(rateLimitKey(ip)).toBe(expected)
		})
	})

	describe('text that is not an address', () => {
		it.each([
			'',
			'not-an-ip',
			'198.51.100',
			'198.51.100.7.8',
			'2001:db8::zz',
			'a, b',
			' 198.51.100.7',
		])('returns %j unchanged', text => {
			expect(rateLimitKey(text)).toBe(text)
		})

		it('returns the original text, zone included, when what is left is not an address', () => {
			expect(rateLimitKey('nonsense%eth0')).toBe('nonsense%eth0')
		})
	})
})
