import type { HederaNetwork } from '@provenue/hedera'

const req = (n: string) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`missing env ${n} (see .env.example)`)
  return v
}
const opt = (n: string, d: string) => process.env[n]?.trim() || d

export const HEDERA_RPC: Record<HederaNetwork, string> = {
  'hedera:mainnet': 'https://mainnet.hashio.io/api',
  'hedera:testnet': 'https://testnet.hashio.io/api',
}

export function loadConfig() {
  const network = opt('HOLDCO_NETWORK', 'hedera:testnet') as HederaNetwork
  return {
    network,
    name: opt('HOLDCO_ENS_NAME', 'holdco.provenue.eth'),
    accountId: req('HOLDCO_ACCOUNT_ID'),
    privateKey: req('HOLDCO_PRIVATE_KEY'),
    /** Treasury account controlled by the HUMAN approver key; over-threshold funding is a scheduled transfer from it. */
    treasuryAccountId: opt('HOLDCO_TREASURY_ACCOUNT_ID', ''),
    rpcUrl: opt('HEDERA_RPC_URL', HEDERA_RPC[network]),
    usdc: opt('USDC_TOKEN_ID', network === 'hedera:mainnet' ? '0.0.456858' : '0.0.429274'),
    decisionsTopic: req('HCS_DECISIONS_TOPIC'),
    marketTopic: req('HCS_MARKET_TOPIC'),
    /** Where an acquired ENS name goes on Sepolia (DeedHolder, governed by the vault) and who administers its resolver (the vault). */
    nameHolder: opt('HOLDCO_NAME_HOLDER', ''),
    resolverAdmin: opt('HOLDCO_RESOLVER_ADMIN', ''),
    auditorEnsName: opt('AUDITOR_ENS_NAME', 'audit.provenue.eth'),
    sepoliaRpc: opt('SEPOLIA_RPC_URL', 'https://ethereum-sepolia-rpc.publicnode.com'),
    model: opt('HOLDCO_MODEL', 'anthropic/claude-sonnet-5.5'),
    policy: {
      perDealCapUsd: Number(opt('HOLDCO_PER_DEAL_CAP_USD', '200')),
      dailyCapUsd: Number(opt('HOLDCO_DAILY_CAP_USD', '500')),
      approvalThresholdUsd: Number(opt('HOLDCO_APPROVAL_THRESHOLD_USD', '25')),
      auditBudgetUsd: Number(opt('HOLDCO_AUDIT_BUDGET_USD', '2')),
    },
    /** Minimum Proof-of-Real-Revenue score before holdco will even consider a deal. */
    minScore: Number(opt('HOLDCO_MIN_SCORE', '60')),
  }
}
export type HoldcoConfig = ReturnType<typeof loadConfig>
