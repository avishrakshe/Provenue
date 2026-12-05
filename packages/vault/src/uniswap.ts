/**
 * Uniswap Trading API client (https://trade-api.gateway.uniswap.org/v1), following the
 * swap-integration skill. The returned calldata is NOT broadcast by the agent: it becomes a governed
 * Bloxchain request that a human reviewer approves, so decision_origin is "human_mediated".
 *
 * The Deed Vault is a smart account and cannot sign Permit2 EIP-712 messages, so it uses the legacy
 * approval path (ERC-20 approve to the Universal Router, itself a governed request) and CLASSIC routing.
 */
import { type Address, type Hex, isAddress, isHex } from 'viem'

export const UNISWAP_API = 'https://trade-api.gateway.uniswap.org/v1'

/**
 * Ethereum Sepolia (11155111), from https://developers.uniswap.org/docs/protocols/v4/deployments
 * (read 2026-12-05). These are the ONLY router targets the Deed Vault allowlists.
 */
export const UNISWAP_SEPOLIA = {
  universalRouter: '0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b',
  universalRouter_2_1_2: '0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
} as const satisfies Record<string, Address>

export function assertOfficialRouter(to: Address): void {
  const ok = [UNISWAP_SEPOLIA.universalRouter, UNISWAP_SEPOLIA.universalRouter_2_1_2].some((a) => a.toLowerCase() === to.toLowerCase())
  if (!ok) throw new Error(`swap.to ${to} is not an official Uniswap Universal Router on Sepolia`)
}
/** Pinned explicitly, as the API requires. */
export const UNIVERSAL_ROUTER_VERSION = '2.0'
const AGENT_INFO = JSON.stringify({ integration_name: 'swap-integration', decision_origin: 'human_mediated', version: '1.6.0' })

function headers(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'x-universal-router-version': UNIVERSAL_ROUTER_VERSION,
    'x-agent-info': AGENT_INFO,
  }
}

async function call<T>(apiKey: string, path: string, body: unknown, attempts = 4): Promise<T> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${UNISWAP_API}${path}`, { method: 'POST', headers: headers(apiKey), body: JSON.stringify(body) })
    const text = await res.text()
    if ((res.status === 429 || res.status >= 500) && i < attempts) {
      await new Promise((r) => setTimeout(r, Math.min(200 * 2 ** i + Math.random() * 100, 5000)))
      continue
    }
    if (!res.ok) throw new Error(`uniswap ${path} ${res.status}: ${text.slice(0, 400)}`)
    return JSON.parse(text) as T
  }
}

export interface TxRequest {
  readonly to: Address
  readonly from?: Address
  readonly data: Hex
  readonly value: string
  readonly chainId?: number
}

/** Returns the approval tx to submit (as a governed request), or null when already approved. */
export async function checkApproval(apiKey: string, p: { walletAddress: Address; token: Address; amount: string; chainId: number }) {
  if (!isAddress(p.walletAddress) || !isAddress(p.token) || !/^[0-9]+$/.test(p.amount)) throw new Error('invalid approval params')
  const r = await call<{ approval: TxRequest | null }>(apiKey, '/check_approval', p)
  return r.approval
}

export interface QuoteRequest {
  readonly tokenIn: Address
  readonly tokenOut: Address
  /** Smallest units of tokenIn. */
  readonly amount: string
  /** The Deed Vault (the account that holds tokenIn and receives tokenOut). */
  readonly swapper: Address
  readonly chainId: number
  readonly slippageTolerance?: number
}

export type QuoteResponse = Record<string, unknown> & { routing: string; quote: Record<string, unknown> }

export async function quote(apiKey: string, q: QuoteRequest): Promise<QuoteResponse> {
  if (!isAddress(q.tokenIn) || !isAddress(q.tokenOut) || !isAddress(q.swapper) || !/^[0-9]+$/.test(q.amount)) throw new Error('invalid quote params')
  return call<QuoteResponse>(apiKey, '/quote', {
    swapper: q.swapper,
    tokenIn: q.tokenIn,
    tokenOut: q.tokenOut,
    tokenInChainId: String(q.chainId),
    tokenOutChainId: String(q.chainId),
    amount: q.amount,
    type: 'EXACT_INPUT',
    slippageTolerance: q.slippageTolerance ?? 1,
    routingPreference: 'CLASSIC', // a smart account can't sign UniswapX orders
  })
}

/** /swap: the quote response is spread into the body; permitData/permitTransaction are stripped (legacy approval, no Permit2 signature). */
export async function swap(apiKey: string, quoteResponse: QuoteResponse): Promise<TxRequest> {
  if (quoteResponse.routing !== 'CLASSIC') throw new Error(`expected CLASSIC routing, got ${quoteResponse.routing}`)
  const { permitData: _p, permitTransaction: _t, ...clean } = quoteResponse
  const r = await call<{ swap: TxRequest }>(apiKey, '/swap', clean)
  const s = r.swap
  if (!s?.data || s.data === '0x' || !isHex(s.data)) throw new Error('swap.data is empty or not hex (quote may have expired)')
  if (!isAddress(s.to)) throw new Error('swap.to is not a valid address')
  if (s.value === undefined || s.value === null) throw new Error('swap.value missing')
  return s
}

/** Output amount for a CLASSIC quote. */
export function quotedOutput(q: QuoteResponse): string | null {
  const out = (q.quote as { output?: { amount?: string } }).output
  return out?.amount ?? null
}
