import { describe, expect, it } from 'vitest'
import { usdMicrosToTinybars } from '../src/earnouts'

describe('usdMicrosToTinybars', () => {
  it('converts at the mirror rate (1 HBAR = cent_equivalent / hbar_equivalent cents)', () => {
    // 1 HBAR = 10 cents -> $1 = 10 HBAR = 1e9 tinybars
    expect(usdMicrosToTinybars(1_000_000n, { cent_equivalent: 10, hbar_equivalent: 1 })).toBe(1_000_000_000n)
    // mirror-style big numbers: 1 HBAR = 270000/30000 = 9 cents; $0.09 = 1 HBAR
    expect(usdMicrosToTinybars(90_000n, { cent_equivalent: 270_000, hbar_equivalent: 30_000 })).toBe(100_000_000n)
  })
  it('rounds down', () => {
    expect(usdMicrosToTinybars(1n, { cent_equivalent: 3, hbar_equivalent: 1 })).toBe(3333n)
  })
})
