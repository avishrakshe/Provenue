import { keccak256, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { verifyTypedData } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  agentRegistrationKey,
  decodeInterop,
  decodePaymentPreference,
  encodeInterop,
  encodePaymentPreference,
  evmCoinType,
  hederaLongZero,
  longZeroToHedera,
  ownedAccountConsent,
  ownedAccountProofKey,
} from '../src'

describe('ERC-7930 (spec vectors)', () => {
  it('Example 1: Ethereum mainnet address', () => {
    const hex = encodeInterop({ chainType: 0, chainId: 1n, address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045' })
    expect(hex).toBe('0x00010000010114d8da6bf26964af9d7eed9e03e53415d37aa96045')
    expect(decodeInterop(hex)).toEqual({ chainType: 0, chainId: 1n, address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045' })
  })
  it('Example 3: address without chain reference', () => {
    expect(encodeInterop({ chainType: 0, chainId: null, address: '0xd8da6bf26964af9d7eed9e03e53415d37aa96045' })).toBe(
      '0x000100000014d8da6bf26964af9d7eed9e03e53415d37aa96045',
    )
  })
  it('rejects truncated input and trailing bytes', () => {
    expect(() => decodeInterop('0x000100000101')).toThrow()
    expect(() => decodeInterop('0x0001000001010000')).toThrow()
  })
})

describe('ENSIP-31 payment-preference (spec vector)', () => {
  const usdcEth = { chainType: 0, chainId: 1n, address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' as const }
  const usdcBase = { chainType: 0, chainId: 8453n, address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' as const }
  const eth = { chainType: 0, chainId: 1n, address: null }
  const record =
    '0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100'
  it('encodes and decodes the spec example', () => {
    expect(encodePaymentPreference([usdcEth, usdcBase, eth])).toBe(record)
    expect(decodePaymentPreference(record)).toEqual([usdcEth, usdcBase, eth])
  })
  it('voids the whole record if any entry is malformed', () => {
    expect(decodePaymentPreference(`${record}0001`)).toBeNull()
  })
  it('encodes Hedera USDC and HBAR', () => {
    const usdc = hederaLongZero('0.0.456858')
    expect(usdc).toBe('0x000000000000000000000000000000000006f89a')
    expect(longZeroToHedera(usdc)).toBe('0.0.456858')
    const rec = encodePaymentPreference([
      { chainType: 0, chainId: 295n, address: usdc },
      { chainType: 0, chainId: 295n, address: null },
    ])
    expect(decodePaymentPreference(rec)?.map((e) => e.chainId)).toEqual([295n, 295n])
  })
})

describe('ENSIP-25 / ENSIP-11 / ENSIP-28', () => {
  it('ENSIP-25 key matches the spec example', () => {
    expect(agentRegistrationKey({ chainId: 1n, address: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' }, '167')).toBe(
      'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]',
    )
  })
  it('coin type for Hedera mainnet', () => {
    expect(evmCoinType(295)).toBe(2147483943n)
  })
  it('ENSIP-28 consent type hash matches the spec and signatures verify', async () => {
    expect(keccak256(toHex('Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)'))).toBe(
      '0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d',
    )
    const acct = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
    const td = ownedAccountConsent({
      name: 'audit.provenue.eth',
      recordsChainId: 11155111,
      accountChainId: 295n,
      account: acct.address,
      expiresAt: 1798761600n,
    })
    const sig = await acct.signTypedData(td)
    expect(await verifyTypedData({ ...td, address: acct.address, signature: sig })).toBe(true)
    expect(ownedAccountProofKey(295, acct.address)).toBe(`accounts[295][${acct.address.toLowerCase()}]`)
  })
})

describe('ENSIP-28 consent verification', async () => {
  const { verifyOwnedAccountConsent, encodeOwnedAccountProof, EnsReader } = await import('../src')
  const acct = privateKeyToAccount(keccak256(toHex('provenue-test-owned-account')))
  const other = privateKeyToAccount(keccak256(toHex('someone-else')))
  const name = 'audit.provenue.eth'
  const now = 1_800_000_000n
  // a reader whose only record is the proof under test
  const reader = (proof: `0x${string}` | null) =>
    ({ data: async (_n: string, key: string) => (key === ownedAccountProofKey(296, acct.address) ? proof : null) }) as unknown as InstanceType<typeof EnsReader>
  const sign = (signer: typeof acct, expiresAt: bigint, forName = name) =>
    signer.signTypedData(ownedAccountConsent({ name: forName, recordsChainId: 11155111, accountChainId: 296n, account: acct.address, expiresAt }))

  it('accepts a consent signed by the account itself', async () => {
    const proof = encodeOwnedAccountProof(now + 100n, await sign(acct, now + 100n))
    expect(await verifyOwnedAccountConsent(reader(proof), name, 296n, acct.address, 11155111, now)).toEqual({ status: 'valid', expiresAt: now + 100n })
  })
  it('reports an expired consent', async () => {
    const proof = encodeOwnedAccountProof(now - 1n, await sign(acct, now - 1n))
    expect((await verifyOwnedAccountConsent(reader(proof), name, 296n, acct.address, 11155111, now)).status).toBe('expired')
  })
  it('rejects a consent signed by another key, or for another name', async () => {
    const forged = encodeOwnedAccountProof(now + 100n, await sign(other, now + 100n))
    expect((await verifyOwnedAccountConsent(reader(forged), name, 296n, acct.address, 11155111, now)).status).toBe('invalid')
    const wrongName = encodeOwnedAccountProof(now + 100n, await sign(acct, now + 100n, 'holdco.provenue.eth'))
    expect((await verifyOwnedAccountConsent(reader(wrongName), name, 296n, acct.address, 11155111, now)).status).toBe('invalid')
  })
  it('reports a missing proof', async () => {
    expect((await verifyOwnedAccountConsent(reader(null), name, 296n, acct.address, 11155111, now)).status).toBe('missing')
  })
})
