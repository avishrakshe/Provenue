/**
 * Buy a Proof-of-Real-Revenue audit from YOUR OWN Hedera wallet.
 * The auditor is discovered from ENS (audit.<root> -> agent-endpoint[x402]); nothing is hard-coded.
 *
 *   HEDERA_PAYER_ACCOUNT_ID=0.0.x HEDERA_PAYER_PRIVATE_KEY=0x... pnpm tsx scripts/buy-audit.ts 0.0.1234567|agent.eth
 */
import { x402Client } from '@x402/core/client'
import { wrapFetchWithPayment } from '@x402/fetch'
import { createClientHederaSigner, PrivateKey } from '@x402/hedera'
import { ExactHederaScheme } from '@x402/hedera/exact/client'
import { agentEndpointKey, EnsReader, sepoliaClient } from '@provenue/ens'
import { loadEnv } from './env'

loadEnv()
const subject = process.argv[2]
if (!subject) throw new Error('usage: buy-audit.ts <0.0.x | 0x… | name.eth>')
const root = process.env.ENS_ROOT_NAME ?? 'provenue.eth'
const network = (process.env.HEDERA_NETWORK ?? 'hedera:testnet') as 'hedera:testnet' | 'hedera:mainnet'
const payer = process.env.HEDERA_PAYER_ACCOUNT_ID
const key = process.env.HEDERA_PAYER_PRIVATE_KEY
if (!payer || !key) throw new Error('set HEDERA_PAYER_ACCOUNT_ID and HEDERA_PAYER_PRIVATE_KEY (your own wallet)')

// AUDITOR_URL_OVERRIDE is only for testing a local auditor before its ENS record exists.
const endpoint =
  process.env.AUDITOR_URL_OVERRIDE ??
  (await new EnsReader(sepoliaClient(process.env.SEPOLIA_RPC_URL)).text(`audit.${root}`, agentEndpointKey('x402')))
if (!endpoint) throw new Error(`audit.${root} has no agent-endpoint[x402] record`)
console.log(`auditor ${process.env.AUDITOR_URL_OVERRIDE ? '(override)' : 'resolved from ENS'}: ${endpoint}`)

const k = key.replace(/^0x/, '')
const signer = createClientHederaSigner(payer, /^[0-9a-f]{64}$/i.test(k) ? PrivateKey.fromStringECDSA(k) : PrivateKey.fromStringDer(key), { network })
const client = new x402Client().register(network, new ExactHederaScheme(signer))
// PAY_ASSET=HBAR pays with HBAR when the wallet holds no USDC (default: the first option, USDC).
// x402's default spend controls only know stablecoins; replace them with an explicit cap of our own.
client.setSpendControls(false)
client.registerPolicy((_v, accepts) =>
  accepts.filter((r) =>
    process.env.PAY_ASSET === 'HBAR'
      ? r.asset === '0.0.0' && BigInt(r.amount) <= 5n * 100_000_000n // <= 5 HBAR
      : r.asset !== '0.0.0' && BigInt(r.amount) <= 1_000_000n, // <= $1 USDC
  ),
)
const pay = wrapFetchWithPayment(fetch, client)
const q = /^(0\.0\.\d+|0x[0-9a-fA-F]{40})$/.test(subject) ? `account=${subject}` : `name=${subject}`
const res = await pay(`${endpoint.replace(/\/$/, '')}/v1/audit/quick?${q}`)
const body = (await res.json()) as { report?: { result: Record<string, unknown>; narrative?: { text: string } | null }; hcs?: { hashscan: string }; error?: string }
if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(body)}`)
const r = body.report!.result as { verdict: string; authenticityScore: number; verifiedShareBps: number; payerCount: number }
console.log(`verdict ${r.verdict} · score ${r.authenticityScore} · verified ${r.verifiedShareBps / 100}% · ${r.payerCount} payers`)
if (body.report?.narrative) console.log(`\n${body.report.narrative.text}\n`)
console.log(`attested on HCS: ${body.hcs?.hashscan}`)
const settle = res.headers.get('payment-response')
if (settle) console.log(`payment: ${JSON.parse(Buffer.from(settle, 'base64').toString()).transaction}`)
