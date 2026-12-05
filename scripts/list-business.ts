/**
 * Seller: list an agent business for sale.
 *   1. deploy a ProvenueEarnout escrow on Hedera (evaluator = the Auditor's attestation signer,
 *      discovered from ENS -> agent-endpoint[x402] -> /.well-known/agent.json)
 *   2. put the ENS name into ProvenueCustody on Sepolia (payment address -> escrow; seller keeps
 *      agent-endpoint[*] and agent-context)   [skip with --no-custody: used to demo a STALE listing]
 *   3. post the listing to the open HCS market topic
 *
 *   pnpm tsx scripts/list-business.ts <label> --ask 60 --window-days 7 --multiple 12 [--registry 0x..] [--no-custody]
 * env: SELLER_ACCOUNT_ID, SELLER_PRIVATE_KEY (Hedera ECDSA), SELLER_SEPOLIA_PRIVATE_KEY, CUSTODY_ADDRESS,
 *      HCS_MARKET_TOPIC, ENS_ROOT_NAME, ENS_USER_REGISTRY (registry holding <label>.<root>)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import {
  agentEndpointKey,
  dnsEncode,
  encodePaymentPreference,
  EnsReader,
  evmCoinType,
  hederaLongZero,
  sepoliaClient,
} from '@provenue/ens'
import { hashscanContract, hashscanTopic, hederaClient, MirrorClient, publish } from '@provenue/hedera'
import { canonical } from '@provenue/ledger'
import { createPublicClient, createWalletClient, defineChain, type Hex, http, keccak256, parseAbi, parseEther, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const need = (n: string) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`missing env ${n}`)
  return v
}
const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`)
  return i > 0 ? process.argv[i + 1]! : d
}
const label = process.argv[2]
if (!label || label.startsWith('--')) throw new Error('usage: list-business.ts <label> --ask 60 --window-days 7 --multiple 12')
const root = process.env.ENS_ROOT_NAME ?? 'provenue.eth'
const ensName = label.includes('.') ? label : `${label}.${root}`
const ask = Number(arg('ask', '60'))
const windowSeconds = Math.round(Number(arg('window-days', '7')) * 86400)
const multipleBps = Math.round(Number(arg('multiple', '12')) * 10000)
const graceSeconds = Number(arg('grace-seconds', '3600'))
const noCustody = process.argv.includes('--no-custody')
// --asset HBAR: native-HBAR escrow (ask given in HBAR); default USDC (ask given in USD)
const assetArg = (arg('asset', 'USDC') ?? 'USDC').toUpperCase()
const network = (process.env.HOLDCO_NETWORK ?? 'hedera:testnet') as 'hedera:testnet' | 'hedera:mainnet'
const chainId = network === 'hedera:mainnet' ? 295 : 296
const rpc = network === 'hedera:mainnet' ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api'
const usdcId = network === 'hedera:mainnet' ? '0.0.456858' : '0.0.429274'
const registry = (arg('registry') ?? need('ENS_USER_REGISTRY')) as `0x${string}`

// evaluator = the auditor's attestation signer, discovered from ENS
const ens = new EnsReader(sepoliaClient(process.env.SEPOLIA_RPC_URL))
const auditorUrl = await ens.text(`audit.${root}`, agentEndpointKey('x402'))
if (!auditorUrl) throw new Error(`audit.${root} has no agent-endpoint[x402]`)
const card = (await (await fetch(`${auditorUrl.replace(/\/$/, '')}/.well-known/agent.json`)).json()) as { attestationSigner: `0x${string}` }
console.log(`evaluator (from ENS -> ${auditorUrl}): ${card.attestationSigner}`)

// live ENSv2 token id at listing time
const sep = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) })
const labelhash = BigInt(keccak256(toHex(ensName.split('.')[0]!)))
const tokenId = (await sep.readContract({ address: registry, abi: parseAbi(['function getTokenId(uint256) view returns (uint256)']), functionName: 'getTokenId', args: [labelhash] })) as bigint

// 1. escrow on Hedera
const sellerKey = need('SELLER_PRIVATE_KEY') as Hex
const hedera = defineChain({ id: chainId, name: network, nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } })
const seller = privateKeyToAccount(sellerKey)
const hpub = createPublicClient({ chain: hedera, transport: http(rpc) })
const hwallet = createWalletClient({ chain: hedera, account: seller, transport: http(rpc) })
const art = JSON.parse(readFileSync(new URL('../contracts/hedera/out/ProvenueEarnout.sol/ProvenueEarnout.json', import.meta.url), 'utf8'))
const native = assetArg === 'HBAR'
const askUnits = native ? BigInt(Math.round(ask * 1e8)) : BigInt(Math.round(ask * 1e6)) // tinybars | USDC micros
const rate = await new MirrorClient(network).exchangeRate()
const hbarUsd = rate.cent_equivalent / rate.hbar_equivalent / 100
const askUsd = native ? Math.round(ask * hbarUsd * 100) / 100 : ask
const deployTx = await hwallet.deployContract({
  abi: art.abi,
  bytecode: art.bytecode.object,
  args: [native ? '0x0000000000000000000000000000000000000000' : hederaLongZero(usdcId), seller.address, card.attestationSigner, askUnits, BigInt(windowSeconds), multipleBps, BigInt(graceSeconds), ensName, tokenId],
  value: parseEther('5'), // HBAR for the HSS-scheduled finalize call
  gas: 3_000_000n,
})
const escrowEvm = (await hpub.waitForTransactionReceipt({ hash: deployTx })).contractAddress!
const mirror = new MirrorClient(network)
await new Promise((r) => setTimeout(r, 6000))
const escrow = ((await mirror.get<{ contract_id: string }>(`/api/v1/contracts/${escrowEvm}`))?.contract_id ?? escrowEvm) as string
console.log(`escrow ${escrow} (${escrowEvm}) ${hashscanContract(network, escrow)}`)

// 2. custody on Sepolia
let custodyDealId: string | undefined
if (!noCustody) {
  const custody = need('CUSTODY_ADDRESS') as `0x${string}`
  const sSeller = privateKeyToAccount(need('SELLER_SEPOLIA_PRIVATE_KEY') as Hex)
  const sw = createWalletClient({ chain: sepolia, account: sSeller, transport: http(process.env.SEPOLIA_RPC_URL) })
  const custodyAbi = JSON.parse(readFileSync(new URL('../contracts/sepolia/out/ProvenueCustody.sol/ProvenueCustody.json', import.meta.url), 'utf8')).abi
  await sep.waitForTransactionReceipt({
    hash: await sw.writeContract({ address: registry, abi: parseAbi(['function setApprovalForAll(address,bool)']), functionName: 'setApprovalForAll', args: [custody, true] }),
  })
  const listTx = await sw.writeContract({
    address: custody,
    abi: custodyAbi,
    functionName: 'list',
    args: [
      {
        registry,
        labelhash,
        dnsName: dnsEncode(ensName),
        sellerAgent: sSeller.address,
        hederaCoinType: evmCoinType(chainId),
        escrowAddress: escrowEvm,
        paymentPreference: encodePaymentPreference([native ? { chainType: 0, chainId: BigInt(chainId), address: null } : { chainType: 0, chainId: BigInt(chainId), address: hederaLongZero(usdcId) }]),
        textKeys: ['agent-context'],
        textValues: [`${ensName} is for sale on Provenue. During the earn-out, payments to this name go to escrow ${escrow} on Hedera.`],
        delegatedKeys: ['agent-context', 'agent-endpoint[x402]', 'agent-endpoint[mcp]', 'description'],
        hederaEscrow: escrow,
      },
    ],
  })
  const rc = await sep.waitForTransactionReceipt({ hash: listTx })
  custodyDealId = String(BigInt(rc.logs.find((l) => l.address.toLowerCase() === custody.toLowerCase())?.topics[1] ?? '0x0'))
  console.log(`custody deal ${custodyDealId}: https://sepolia.etherscan.io/tx/${listTx}`)
}

// 3. HCS market listing
const listing = {
  type: 'provenue.market.listing',
  v: 1,
  listingId: `${label}-${Date.now().toString(36)}`,
  ensName,
  escrow,
  escrowEvm,
  registry,
  sellerAccount: need('SELLER_ACCOUNT_ID'),
  // the business's track record; holdco trusts it only because this account signs the HCS post below
  revenueAccount: need('SELLER_ACCOUNT_ID'),
  askUsd,
  asset: native ? 'HBAR' : usdcId,
  askUnits: askUnits.toString(),
  windowSeconds,
  multipleBps,
  ensTokenIdAtListing: tokenId.toString(),
  ...(custodyDealId ? { custodyDealId } : {}),
  postedAt: Math.floor(Date.now() / 1000),
}
const client = hederaClient({ network, accountId: need('SELLER_ACCOUNT_ID'), privateKey: sellerKey })
const p = await publish(client, need('HCS_MARKET_TOPIC'), canonical(listing))
console.log(`listed: ${hashscanTopic(network, need('HCS_MARKET_TOPIC'), p.sequence)}`)
writeFileSync(new URL(`../deployments/listing-${listing.listingId}.json`, import.meta.url), JSON.stringify({ ...listing, deployTx }, null, 2))
client.close()
