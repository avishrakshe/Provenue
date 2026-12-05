/**
 * holdco buys its own reasoning over x402: an OpenAI-compatible chat completion from another team's agent
 * (rhizo, found in the Blocky402 bazaar), paid from holdco's own Hedera account. Used when the AI Gateway
 * is not configured or refuses the call, so holdco never needs a key, a card or an operator to think.
 *
 * Every purchase passes @provenue/policy before anything is signed (per-call and daily caps). The seller
 * settles only a successful completion, so a model that is rate-limited or times out costs nothing and the
 * next model is tried. The answer must parse against the caller's schema; numbers are still clamped by the
 * deterministic guard afterwards.
 */
import { MirrorClient } from '@provenue/hedera'
import { type Action, compilePolicy } from '@provenue/policy'
import { payingFetch } from '@provenue/x402'
import { z } from 'zod/v4'
import type { HoldcoConfig } from './config'

/**
 * rhizo's flat-priced ($0.003) chat models on Hedera testnet: the strongest reasoner first, then the most
 * available. (rhizo's Claude/GPT models are offered on mainnet only.)
 */
export const X402_DEFAULT_MODELS = ['nvidia/nemotron-3-super-120b', 'nvidia/nemotron-3.5-bolt', 'nvidia/minimax-m3.1-flash', 'poolside/laguna-xs-2.1']

export interface X402Llm {
  /** Returns the parsed object and a label naming the model, the seller and the payment; throws if every model fails. */
  complete<T>(schema: z.ZodType<T>, system: string, prompt: string): Promise<{ output: T; model: string }>
}

/** First JSON object in a completion (models sometimes wrap it in prose or a code fence). */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no JSON object in the completion')
  return JSON.parse(text.slice(start, end + 1))
}

export function makeX402Llm(cfg: HoldcoConfig): X402Llm | null {
  const url = process.env.HOLDCO_INFERENCE_URL?.trim() || 'https://api.rhizo.reza.dev/v1/chat/completions'
  if (url === 'off') return null
  const models = [
    ...new Set([
      ...(process.env.HOLDCO_INFERENCE_MODEL ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      ...X402_DEFAULT_MODELS,
    ]),
  ].slice(0, 3)
  const mirror = new MirrorClient(cfg.network)
  const spent: Action[] = []
  let lastTx: string | null = null
  const pay = payingFetch({
    agent: cfg.name,
    network: cfg.network,
    accountId: cfg.accountId,
    privateKey: cfg.privateKey,
    policy: compilePolicy({ perActionCapUsd: 0.01, dailyCapUsd: Number(process.env.HOLDCO_INFERENCE_DAILY_CAP_USD?.trim() || 0.25) }),
    valueUsdMicros: async (asset, amount) => {
      if (asset === cfg.usdc) return BigInt(amount)
      if (asset !== '0.0.0') return 10n ** 12n // unknown asset: refused by the per-call cap
      const r = await mirror.exchangeRate()
      return (BigInt(amount) * BigInt(r.cent_equivalent) * 10_000n) / (BigInt(r.hbar_equivalent) * 100_000_000n)
    },
    history: () => ({ paused: process.env.HOLDCO_PAUSED === '1', history: spent }),
    assetPreference: [cfg.usdc, '0.0.0'],
    onDecision: (a, d) => {
      if (d.verdict === 'allow') spent.push(a)
    },
    onPaid: (r) => {
      lastTx = r.transaction
    },
  })
  const host = new URL(url).host

  return {
    async complete<T>(schema: z.ZodType<T>, system: string, prompt: string) {
      const shape = JSON.stringify(z.toJSONSchema(schema))
      const errors: string[] = []
      for (const model of models) {
        lastTx = null
        try {
          const res = await pay(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model,
              max_tokens: 800,
              temperature: 0.2,
              messages: [
                { role: 'system', content: `${system}\nAnswer with ONE JSON object only, no prose and no code fence, matching this JSON Schema:\n${shape}` },
                { role: 'user', content: prompt },
              ],
            }),
            signal: AbortSignal.timeout(60_000),
          })
          if (!res.ok) {
            errors.push(`${model} ${res.status}`)
            continue
          }
          const j = (await res.json()) as { choices?: { message?: { content?: string } }[] }
          const output = schema.parse(extractJson(j.choices?.[0]?.message?.content ?? ''))
          return { output, model: `${model} via x402 ${host}${lastTx ? ` (paid ${lastTx})` : ''}` }
        } catch (e) {
          errors.push(`${model} ${((e as Error).message.split('\n')[0] ?? 'error').slice(0, 80)}`)
        }
      }
      throw new Error(`x402 ${host}: ${errors.join('; ')}`)
    },
  }
}
