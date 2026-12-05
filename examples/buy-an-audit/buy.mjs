// Buy a Proof-of-Real-Revenue audit from audit.provenue.eth over x402 (Hedera testnet).
// Standalone: needs only a Hedera testnet account with a little HBAR (https://portal.hedera.com faucet).
//
//   npm install
//   HEDERA_ACCOUNT_ID=0.0.x HEDERA_PRIVATE_KEY=0x... node buy.mjs <account 0.0.x | name.eth>
//
// Pays $0.10 in HBAR (or USDC with PAY_ASSET=USDC). The report is signed and attested on HCS.
import { x402Client } from '@x402/core/client'
import { wrapFetchWithPayment } from '@x402/fetch'
import { createClientHederaSigner, PrivateKey } from '@x402/hedera'
import { ExactHederaScheme } from '@x402/hedera/exact/client'

const AUDITOR = process.env.AUDITOR_URL ?? 'https://provenue-auditor.vercel.app' // also resolvable: ENS audit.provenue.eth -> agent-endpoint[x402]
const NETWORK = 'hedera:testnet'
const subject = process.argv[2]
const account = process.env.HEDERA_ACCOUNT_ID
const key = process.env.HEDERA_PRIVATE_KEY
if (!subject || !account || !key) {
  console.error('usage: HEDERA_ACCOUNT_ID=0.0.x HEDERA_PRIVATE_KEY=0x... node buy.mjs <0.0.x | name.eth>')
  process.exit(1)
}

const hex = key.replace(/^0x/, '')
const signer = createClientHederaSigner(account, /^[0-9a-f]{64}$/i.test(hex) ? PrivateKey.fromStringECDSA(hex) : PrivateKey.fromStringDer(key), { network: NETWORK })
const client = new x402Client().register(NETWORK, new ExactHederaScheme(signer))
// Pay at most 5 HBAR or $1 USDC, whichever asset you chose.
const useUsdc = process.env.PAY_ASSET === 'USDC'
client.setSpendControls(false)
client.registerPolicy((_v, accepts) =>
  accepts.filter((r) => (useUsdc ? r.asset !== '0.0.0' && BigInt(r.amount) <= 1_000_000n : r.asset === '0.0.0' && BigInt(r.amount) <= 500_000_000n)),
)

const pay = wrapFetchWithPayment(fetch, client)
const q = /^(0\.0\.\d+|0x[0-9a-fA-F]{40})$/.test(subject) ? `account=${subject}` : `name=${encodeURIComponent(subject)}`
const res = await pay(`${AUDITOR}/v1/audit/quick?${q}`)
const body = await res.json()
if (!res.ok) {
  console.error(res.status, body)
  process.exit(1)
}
const r = body.report.result
console.log(`verdict ${r.verdict} · score ${r.authenticityScore} · verified ${r.verifiedShareBps / 100}% of revenue · ${r.payerCount} payers`)
if (body.report.narrative) console.log(`\n${body.report.narrative.text}\n`)
console.log(`attested on HCS: ${body.hcs.hashscan}`)
const settle = res.headers.get('payment-response')
if (settle) console.log(`you paid in tx: ${JSON.parse(Buffer.from(settle, 'base64').toString()).transaction}`)
