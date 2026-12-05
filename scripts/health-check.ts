/** Read-only: live endpoints, Hedera + Sepolia balances, ENS label availability. Spends nothing. */
import { createPublicClient, formatEther, http, keccak256, parseAbi, toHex, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const env = (n: string) => process.env[n]?.trim() ?? ''
const mirror = 'https://testnet.mirrornode.hedera.com'

console.log('--- endpoints')
for (const u of [env('WEB_PUBLIC_URL') || 'https://provenue.vercel.app', `${env('AUDITOR_PUBLIC_URL') || 'https://provenue-auditor.vercel.app'}/.well-known/agent.json`]) {
  try {
    const r = await fetch(u)
    console.log(`${r.status} ${u}`)
  } catch (e) {
    console.log(`DOWN ${u}: ${(e as Error).message}`)
  }
}

console.log('--- hedera testnet (HBAR / USDC 0.0.429274)')
const hed: Record<string, string> = {
  seller: env('SELLER_ACCOUNT_ID'),
  holdco: env('HOLDCO_ACCOUNT_ID'),
  treasury: env('HOLDCO_TREASURY_ACCOUNT_ID'),
  auditor: env('AUDITOR_ACCOUNT_ID'),
  operator: env('HEDERA_OPERATOR_ACCOUNT_ID'),
  relayer: env('RELAYER_HEDERA_ACCOUNT_ID'),
  funder: '0.0.11726613',
}
for (const [name, id] of Object.entries(hed)) {
  if (!id) continue
  const a = (await (await fetch(`${mirror}/api/v1/accounts/${id}`)).json()) as { balance?: { balance: number; tokens: { token_id: string; balance: number }[] } }
  const usdc = a.balance?.tokens.find((t) => t.token_id === '0.0.429274')?.balance ?? 0
  console.log(`${name.padEnd(9)} ${id.padEnd(13)} ${((a.balance?.balance ?? 0) / 1e8).toFixed(2).padStart(10)} HBAR  ${(usdc / 1e6).toFixed(2)} USDC`)
}

console.log('--- sepolia ETH')
const sep = createPublicClient({ chain: sepolia, transport: http(env('SEPOLIA_RPC_URL') || undefined) })
for (const k of ['SELLER_SEPOLIA_PRIVATE_KEY', 'ENS_OWNER_PRIVATE_KEY', 'RELAYER_PRIVATE_KEY', 'VAULT_BROADCASTER_PRIVATE_KEY', 'HOLDCO_PRIVATE_KEY']) {
  if (!env(k)) continue
  const addr = privateKeyToAccount(env(k) as Hex).address
  console.log(`${k.padEnd(30)} ${addr} ${formatEther(await sep.getBalance({ address: addr }))} ETH`)
}

console.log('--- ENS resolution (live, ENSv2 Sepolia)')
{
  const { EnsReader, resolveAgent } = await import('@provenue/ens')
  const ens = new EnsReader(sep as never)
  const root = env('ENS_ROOT_NAME') || 'provenue.eth'
  for (const label of ['audit', 'holdco', 'market', 'weather', 'translate', 'summarize']) {
    try {
      const p = await resolveAgent(ens, `${label}.${root}`, 296, ['x402', 'mcp', 'web'])
      const hed = p.hederaEvmAddress ? (await (await fetch(`${mirror}/api/v1/accounts/${p.hederaEvmAddress}`)).json() as { account?: string }).account ?? p.hederaEvmAddress : '-'
      const eps = Object.entries(p.endpoints).map(([k, v]) => `${k}=${v}`).join(' ') || '-'
      console.log(`${label.padEnd(10)} hedera ${String(hed).padEnd(14)} pay-pref ${p.paymentPreference?.length ?? 0}  endpoints ${eps}`)
    } catch (e) {
      console.log(`${label.padEnd(10)} ERROR ${(e as Error).message.split('\n')[0]}`)
    }
  }
}

console.log('--- ENS labels under the user registry')
const reg = env('ENS_USER_REGISTRY') as `0x${string}`
const abi = parseAbi(['function getTokenId(uint256) view returns (uint256)', 'function ownerOf(uint256) view returns (address)'])
for (const label of (process.argv[2] ?? 'weather,translate,audit,holdco,market,summarize,search,code').split(',')) {
  const lh = BigInt(keccak256(toHex(label)))
  try {
    const id = (await sep.readContract({ address: reg, abi, functionName: 'getTokenId', args: [lh] })) as bigint
    const owner = (await sep.readContract({ address: reg, abi, functionName: 'ownerOf', args: [id] }).catch(() => '(none)')) as string
    console.log(`${label.padEnd(10)} owner ${owner}`)
  } catch (e) {
    console.log(`${label.padEnd(10)} ${(e as Error).message.split('\n')[0]}`)
  }
}
