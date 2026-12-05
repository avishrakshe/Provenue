/**
 * Holdco's on-chain actions on Hedera. The escrow is an EVM contract, so viem over the Hedera JSON-RPC
 * relay (hashio) is used for approve/deposit/finalize; HCS and scheduled transactions use the Hiero SDK.
 */
import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  ScheduleCreateTransaction,
  TokenId,
  TransferTransaction,
} from '@hiero-ledger/sdk'
import { hederaLongZero } from '@provenue/ens'
import { toMirrorTxId } from '@provenue/hedera'
import { createPublicClient, createWalletClient, defineChain, type Hex, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { HoldcoConfig } from './config'

/**
 * deposit() schedules finalize through HSS (HIP-1215), which used ~1.53M gas on testnet; with 800k the
 * schedule silently failed. The escrow now reverts below MIN_SCHEDULE_GAS (1.7M left), so send 2.2M.
 */
export const DEPOSIT_GAS = 2_200_000n

export const ESCROW_ABI = parseAbi([
  'function deposit(uint256 observedEnsTokenId) payable',
  'function finalize()',
  'function status() view returns (uint8)',
  'function askPrice() view returns (uint256)',
  'function windowEnd() view returns (uint64)',
  'function windowRevenue() view returns (uint256)',
  'function attested() view returns (bool)',
  'function verifiedRevenue() view returns (uint256)',
  'function price() view returns (uint256)',
  'function ensTokenIdAtListing() view returns (uint256)',
])
const ERC20 = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
])
export const ESCROW_STATUS = ['LISTED', 'ACTIVE', 'SETTLED', 'REFUNDED', 'CANCELLED', 'STALE'] as const

export function hederaEvm(cfg: HoldcoConfig) {
  const chain = defineChain({
    id: cfg.network === 'hedera:mainnet' ? 295 : 296,
    name: cfg.network,
    nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  })
  const key = (cfg.privateKey.startsWith('0x') ? cfg.privateKey : `0x${cfg.privateKey}`) as Hex
  const account = privateKeyToAccount(key)
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) })
  const wallet = createWalletClient({ chain, account, transport: http(cfg.rpcUrl) })
  const usdc = hederaLongZero(cfg.usdc)

  async function send(to: `0x${string}`, abi: typeof ESCROW_ABI | typeof ERC20, fn: string, args: unknown[], gas = 800_000n) {
    const hash = await wallet.writeContract({ address: to, abi: abi as never, functionName: fn as never, args: args as never, gas })
    const r = await pub.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`${fn} reverted (${hash})`)
    return hash
  }

  return {
    evmAddress: account.address,
    async escrowState(escrow: `0x${string}`) {
      const read = (fn: string) => pub.readContract({ address: escrow, abi: ESCROW_ABI, functionName: fn as never })
      const [status, ask, windowEnd, revenue, attested, verified, price] = await Promise.all([
        read('status'), read('askPrice'), read('windowEnd'), read('windowRevenue'), read('attested'), read('verifiedRevenue'), read('price'),
      ])
      return {
        status: ESCROW_STATUS[Number(status)] ?? String(status),
        askPrice: ask as bigint,
        windowEnd: Number(windowEnd),
        windowRevenue: revenue as bigint,
        attested: attested as boolean,
        verifiedRevenue: verified as bigint,
        price: price as bigint,
      }
    },
    async usdcBalance() {
      return (await pub.readContract({ address: usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] })) as bigint
    },
    /**
     * USDC escrow: HTS allowance via the token's ERC-20 facade, then deposit.
     * Native-HBAR escrow: deposit with value (tinybars x 1e10 = weibars on the JSON-RPC relay).
     */
    async deposit(escrow: `0x${string}`, amount: bigint, observedEnsTokenId: bigint, native = false) {
      if (native) {
        const hash = await wallet.writeContract({
          address: escrow,
          abi: ESCROW_ABI,
          functionName: 'deposit',
          args: [observedEnsTokenId],
          value: amount * 10_000_000_000n,
          gas: DEPOSIT_GAS,
        })
        const r = await pub.waitForTransactionReceipt({ hash })
        if (r.status !== 'success') throw new Error(`deposit reverted (${hash})`)
        return { approveTx: null as `0x${string}` | null, depositTx: hash }
      }
      const approveTx = await send(usdc, ERC20, 'approve', [escrow, amount])
      const depositTx = await send(escrow, ESCROW_ABI, 'deposit', [observedEnsTokenId], DEPOSIT_GAS)
      return { approveTx, depositTx }
    },
    async hbarBalanceTinybars() {
      return (await pub.getBalance({ address: account.address })) / 10_000_000_000n
    },
    finalize(escrow: `0x${string}`) {
      return send(escrow, ESCROW_ABI, 'finalize', [])
    },
  }
}

/**
 * Human approval for an over-threshold deal: a scheduled HTS transfer from the treasury (human key)
 * to holdco. It executes only once the human signs the schedule (ScheduleSign, from the dashboard or
 * a wallet). Holdco cannot deposit more than its own balance, so the deal waits for that signature.
 */
export async function scheduleTreasuryFunding(client: Client, cfg: HoldcoConfig, amountUnits: bigint, memo: string, native = false) {
  if (!cfg.treasuryAccountId) throw new Error('HOLDCO_TREASURY_ACCOUNT_ID not set')
  const inner = native
    ? new TransferTransaction()
        .addHbarTransfer(AccountId.fromString(cfg.treasuryAccountId), Hbar.fromTinybars(-Number(amountUnits)))
        .addHbarTransfer(AccountId.fromString(cfg.accountId), Hbar.fromTinybars(Number(amountUnits)))
    : new TransferTransaction()
        .addTokenTransfer(TokenId.fromString(cfg.usdc), AccountId.fromString(cfg.treasuryAccountId), -Number(amountUnits))
        .addTokenTransfer(TokenId.fromString(cfg.usdc), AccountId.fromString(cfg.accountId), Number(amountUnits))
  const tx = await new ScheduleCreateTransaction()
    .setScheduledTransaction(inner)
    .setScheduleMemo(memo.slice(0, 100))
    .setPayerAccountId(AccountId.fromString(cfg.accountId))
    .execute(client)
  const receipt = await tx.getReceipt(client)
  return {
    scheduleId: receipt.scheduleId!.toString(),
    scheduledTxId: receipt.scheduledTransactionId ? toMirrorTxId(receipt.scheduledTransactionId.toString()) : null,
    createTxId: toMirrorTxId(tx.transactionId.toString()),
  }
}

export function holdcoClient(cfg: HoldcoConfig): Client {
  const c = cfg.network === 'hedera:mainnet' ? Client.forMainnet() : Client.forTestnet()
  const k = cfg.privateKey.replace(/^0x/, '')
  c.setOperator(AccountId.fromString(cfg.accountId), /^[0-9a-f]{64}$/i.test(k) ? PrivateKey.fromStringECDSA(k) : PrivateKey.fromStringDer(k))
  return c
}
