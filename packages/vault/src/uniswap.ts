/**
 * Uniswap Trading API client (https://trade-api.gateway.uniswap.org/v1). The returned calldata is NOT
 * sent by the agent: it becomes a governed Bloxchain request that a human reviewer approves.
 */
import type { Address, Hex } from 'viem'

export const UNISWAP_API = 'https://trade-api.gateway.uniswap.org/v1'
/** Pinned explicitly, as the API requires; see FEEDBACK.md. */
export const UNIVERSAL_ROUTER_VERSION = '2.0'

export interface QuoteRequest {
  readonly tokenIn: Address
  readonly tokenOut: Address
  readonly amount: string
  readonly swapper: Address
  readonly chainId: number
  readonly slippageTolerance?: number
}

async function call<T>(apiKey: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${UNISWAP_API}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'x-universal-router-version': UNIVERSAL_ROUTER_VERSION,
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`uniswap ${path} ${res.status}: ${text.slice(0, 400)}`)
  return JSON.parse(text) as T
}

export function checkApproval(apiKey: string, p: { walletAddress: Address; token: Address; amount: string; chainId: number }) {
  return call<{ approval: { to: Address; data: Hex; value: string } | null }>(apiKey, '/check_approval', p)
}

export function quote(apiKey: string, q: QuoteRequest) {
  return call<{ quote: Record<string, unknown>; routing: string; permitData?: unknown }>(apiKey, '/quote', {
    type: 'EXACT_INPUT',
    tokenInChainId: q.chainId,
    tokenOutChainId: q.chainId,
    tokenIn: q.tokenIn,
    tokenOut: q.tokenOut,
    amount: q.amount,
    swapper: q.swapper,
    slippageTolerance: q.slippageTolerance ?? 1,
    routingPreference: 'CLASSIC',
  })
}

export function swap(apiKey: string, quoteResponse: { quote: unknown }) {
  return call<{ swap: { to: Address; data: Hex; value: string; from: Address; chainId: number } }>(apiKey, '/swap', {
    quote: quoteResponse.quote,
  })
}
