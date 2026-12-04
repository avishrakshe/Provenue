import { encodeAbiParameters, type Hex, hashTypedData, namehash, parseAbiParameters } from 'viem'
import { CHAIN_TYPE_EIP155, encodeInterop } from './erc7930'

/** ENSIP-11 coin type for an EVM chain: 0x80000000 | chainId. */
export function evmCoinType(chainId: number | bigint): bigint {
  return 0x80000000n | BigInt(chainId)
}

/** ENSIP-26 text keys. */
export const AGENT_CONTEXT = 'agent-context'
export const agentEndpointKey = (protocol: 'mcp' | 'a2a' | 'web' | 'x402' | (string & {})) => `agent-endpoint[${protocol}]`

/** ENSIP-25 text key: `agent-registration[<7930 registry>][<agentId>]`, value "1". */
export function agentRegistrationKey(registry: { chainId: bigint; address: Hex }, agentId: string): string {
  if (/[[\]]/.test(agentId)) throw new Error('agentId must not contain [ or ]')
  const r = encodeInterop({ chainType: CHAIN_TYPE_EIP155, chainId: registry.chainId, address: registry.address })
  return `agent-registration[${r}][${agentId}]`
}

/** ENSIP-31 data key. */
export const PAYMENT_PREFERENCE = 'payment-preference'

/** ENSIP-28 data keys and values. */
export const ownedAccountsKey = (chainId: number | bigint) => `accounts[${BigInt(chainId).toString()}]`
export const ownedAccountProofKey = (chainId: number | bigint, account: Hex) =>
  `accounts[${BigInt(chainId).toString()}][${account.toLowerCase()}]`

export function encodeOwnedAccounts(accounts: readonly Hex[]): Hex {
  return encodeAbiParameters(
    accounts.map(() => ({ type: 'address' })),
    accounts,
  )
}

export function encodeOwnedAccountProof(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters(parseAbiParameters('uint256, bytes'), [expiresAt, signature])
}

/** EIP-712 consent an owned account signs (ENSIP-28). */
export function ownedAccountConsent(p: {
  name: string
  recordsChainId: number
  accountChainId: bigint
  account: Hex
  expiresAt: bigint
}) {
  return {
    domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: p.recordsChainId },
    types: {
      Consent: [
        { name: 'node', type: 'bytes32' },
        { name: 'accountChainId', type: 'uint256' },
        { name: 'account', type: 'address' },
        { name: 'expiresAt', type: 'uint256' },
      ],
    },
    primaryType: 'Consent' as const,
    message: { node: namehash(p.name), accountChainId: p.accountChainId, account: p.account, expiresAt: p.expiresAt },
  }
}

export function ownedAccountConsentDigest(p: Parameters<typeof ownedAccountConsent>[0]): Hex {
  return hashTypedData(ownedAccountConsent(p))
}
