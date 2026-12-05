import type { HederaNetwork } from '@provenue/hedera'

function req(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) throw new Error(`missing env ${name} (see .env.example)`)
  return v
}
const opt = (name: string, d: string) => process.env[name]?.trim() || d

/** USDC token ids, from Circle's Hedera docs, verified on the mirror nodes (see NOTES.md). */
export const USDC: Record<HederaNetwork, string> = {
  'hedera:mainnet': '0.0.456858',
  'hedera:testnet': '0.0.429274',
}
export const FACILITATOR: Record<HederaNetwork, string> = {
  'hedera:mainnet': 'https://api.blocky402.com',
  // Blocky402's testnet facilitator: hedera:testnet exact + bazaar discovery
  'hedera:testnet': 'https://api.testnet.blocky402.com',
}

/** rhizo's flat-priced chat models (GET /v1/models, pricing.request = 0.003), most reliable first. */
export const INFERENCE_FALLBACK_MODELS = ['nvidia/nemotron-3.5-bolt', 'nvidia/nemotron-3-super-120b', 'nvidia/minimax-m3.1-flash', 'poolside/laguna-xs-2.1']

export function loadConfig() {
  const network = opt('AUDITOR_NETWORK', 'hedera:testnet') as HederaNetwork
  return {
    network,
    name: opt('AUDITOR_ENS_NAME', 'audit.provenue.eth'),
    accountId: req('AUDITOR_ACCOUNT_ID'),
    privateKey: req('AUDITOR_PRIVATE_KEY'),
    booksTopic: req('HCS_BOOKS_TOPIC'),
    attestTopic: req('HCS_ATTEST_TOPIC'),
    facilitatorUrl: opt('FACILITATOR_URL', FACILITATOR[network]),
    usdc: opt('USDC_TOKEN_ID', USDC[network]),
    priceQuickUsd: Number(opt('PRICE_QUICK_USD', '0.10')),
    priceDeepUsd: Number(opt('PRICE_DEEP_USD', '0.50')),
    /** Our own wallets: payments from these are booked as TEST and excluded from P&L. */
    ownAccounts: opt('OWN_ACCOUNTS', '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    inferenceUrl: opt('INFERENCE_URL', 'https://api.rhizo.reza.dev/v1/chat/completions'),
    /**
     * Models to try, in order: INFERENCE_MODEL (comma-separated) first, then rhizo's other flat-priced
     * ($0.003) chat models. A seller's upstream is often rate-limited or slow for one model while another
     * answers; x402 settles only on success, so a failed attempt costs nothing.
     */
    inferenceModels: [
      ...new Set([
        ...opt('INFERENCE_MODEL', '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ...INFERENCE_FALLBACK_MODELS,
      ]),
    ],
    priceFeedUrl: opt('PRICE_FEED_URL', 'https://oracle7-production.up.railway.app/quote/HBAR-USD'),
    /** Daily cap on what the auditor itself may spend on inference/data. */
    spendDailyCapUsd: Number(opt('AUDITOR_SPEND_DAILY_CAP_USD', '2')),
    sepoliaRpc: opt('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com'),
    ensHederaChainId: (network === 'hedera:mainnet' ? 295 : 296) as 295 | 296,
    publicUrl: opt('AUDITOR_PUBLIC_URL', 'http://localhost:8787'),
    port: Number(opt('PORT', '8787')),
  }
}
export type AuditorConfig = ReturnType<typeof loadConfig>
