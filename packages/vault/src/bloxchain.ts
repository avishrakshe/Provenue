/**
 * Holdco Deed Vault on Bloxchain (Sepolia).
 *
 * Roles:
 *  - Owner (a human): configures the account; the only role that can move names (time-locked).
 *  - Broadcaster (a reviewer service run by a human): executes approved meta-transactions. Never the agent.
 *  - Recovery.
 *  - HOLDCO_REQUESTER (the holdco agent's key): may only SIGN a request for allowlisted calls
 *    (ENS setText on acquired names, Uniswap swaps). It cannot execute, and it has no permission
 *    at all on name transfers.
 *
 * Whitelisting is not permission: targets are allowlisted per function selector (TargetNotWhitelisted
 * otherwise) AND the signer's role must hold the action for that selector (NoPermission otherwise).
 */
import BasicAccountAbi from '@bloxchain/contracts/abi/BasicAccount.abi.json' with { type: 'json' }
import EngineBloxAbi from '@bloxchain/contracts/abi/EngineBlox.abi.json' with { type: 'json' }
import GuardControllerAbi from '@bloxchain/contracts/abi/GuardController.abi.json' with { type: 'json' }
import RuntimeRBACAbi from '@bloxchain/contracts/abi/RuntimeRBAC.abi.json' with { type: 'json' }
import official from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' }
import {
  assertNetworkIsOfficial,
  BasicFactory,
  basicFactorySendGasLimit,
  CORE_ROLE_HASHES,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OPS,
  GuardConfigActionType,
  GuardController,
  getBitValue,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  type MetaTransaction,
  MetaTransactionSigner,
  metaTxDeadlineFor,
  RoleConfigActionType,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RB,
  RUNTIME_RBAC_OPERATION_TYPES as RB_OPS,
  resolveHandlerForSelectors,
  readInnerOutcomes,
  resolveOfficialNetwork,
  RuntimeRBAC,
  roleConfigBatchExecutionParams,
  TxAction,
} from '@bloxchain/sdk'
import {
  type Abi,
  type Address,
  type Chain,
  decodeErrorResult,
  encodeAbiParameters,
  type Hex,
  keccak256,
  type PublicClient,
  toFunctionSelector,
  toHex,
  type WalletClient,
} from 'viem'

export const HOLDCO_REQUESTER = 'HOLDCO_REQUESTER'
export const holdcoRequesterRoleHash = keccak256(toHex(HOLDCO_REQUESTER))

/** Function signatures the vault can be asked to call. */
export const SIGS = {
  ensSetText: 'setText(bytes,string,string)',
  /** ProvenueDeedHolder.transferName: the only way a held name can move. */
  nameTransfer: 'transferName(address,uint256,address)',
  routerExecute: 'execute(bytes,bytes[],uint256)',
  erc20Approve: 'approve(address,uint256)',
} as const
export const SEL = Object.fromEntries(Object.entries(SIGS).map(([k, v]) => [k, toFunctionSelector(v)])) as Record<
  keyof typeof SIGS,
  Hex
>

export function officialSepolia() {
  const network = resolveOfficialNetwork(official as never, 11155111)
  assertNetworkIsOfficial(network)
  return {
    network,
    mint: getOfficialBasicMint(network),
    gasLimit: basicFactorySendGasLimit(network),
    guardDefs: getOfficialAddress(network, 'GuardControllerDefinitions'),
    rbacDefs: getOfficialAddress(network, 'RuntimeRBACDefinitions'),
  }
}

export interface Ctx {
  readonly publicClient: PublicClient
  readonly chain: Chain
  readonly vault: Address
}

const bit = (...a: TxAction[]) => getBitValue(createBitmapFromActions(a))

/** Mints a BasicAccount from the official BasicFactory. Must be sent by `owner` (an EOA). */
export async function mintVault(
  publicClient: PublicClient,
  chain: Chain,
  ownerWallet: WalletClient,
  roles: { broadcaster: Address; recovery: Address; timeLockPeriodSec: bigint },
): Promise<{ vault: Address; txHash: Hex }> {
  const o = officialSepolia()
  const owner = ownerWallet.account!.address
  const factory = new BasicFactory(publicClient, ownerWallet, o.mint.factory as Address, chain, o.gasLimit as never)
  const res = await factory.cloneBlox(
    { initialOwner: owner, broadcaster: roles.broadcaster, recovery: roles.recovery, timeLockPeriodSec: roles.timeLockPeriodSec },
    { from: owner },
  )
  const receipt = await publicClient.waitForTransactionReceipt({ hash: res.hash })
  const vault = factory.cloneAddressFromReceipt(receipt as never) as Address | undefined
  if (!vault) throw new Error(`no clone address in ${res.hash}`)
  return { vault, txHash: res.hash }
}

/** Owner signs a config batch meta-tx (self-call), returned for the broadcaster. */
async function ownerSignBatch(
  ctx: Ctx,
  ownerWallet: WalletClient,
  handler: Hex,
  executionSelector: Hex,
  executionParams: Hex,
  operationType: Hex,
): Promise<MetaTransaction> {
  const owner = ownerWallet.account!.address
  const gc = new GuardController(ctx.publicClient, ownerWallet, ctx.vault, ctx.chain)
  const params = await gc.createMetaTxParams(ctx.vault, handler, TxAction.SIGN_META_REQUEST_AND_APPROVE, 3600n as never, 0n, owner)
  // inner gas for the config batch; the outer tx gets more (63/64 rule) so the inner call never runs dry
  const unsigned = await gc.generateUnsignedMetaTransactionForNew(owner, ctx.vault, 0n, 12_000_000n, operationType, executionSelector, executionParams, params)
  return new MetaTransactionSigner(ctx.publicClient, ownerWallet, ctx.vault, ctx.chain).signMetaTransactionWithWallet(unsigned)
}

export interface Allowlist {
  /** ENS resolvers of acquired names (setText). */
  readonly resolvers: readonly Address[]
  /** ProvenueDeedHolder(s) holding acquired names for this vault (transfer: owner + time lock only). */
  readonly deedHolders: readonly Address[]
  /** Uniswap Universal Router (execute). */
  readonly routers: readonly Address[]
  /** ERC-20s the vault may approve (USDC, WETH) for Permit2. */
  readonly tokens: readonly Address[]
}

/**
 * Registers the functions, allowlists the targets and creates HOLDCO_REQUESTER with SIGN-only
 * permissions. Each batch is signed by the owner and executed by the broadcaster.
 */
export async function configureVault(
  ctx: Ctx,
  ownerWallet: WalletClient,
  broadcasterWallet: WalletClient,
  requester: Address,
  allow: Allowlist,
  opts: { registerFunctions?: boolean } = {},
): Promise<{ guardTx: Hex; roleTx: Hex }> {
  const o = officialSepolia()
  const pc = ctx.publicClient
  const bcast = broadcasterWallet.account!.address
  const anyMeta = [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE]
  const timeLock = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL]

  // Idempotent: only register functions / allowlist targets that are not already configured, so a
  // rerun after a partial failure never trips ResourceAlreadyExists.
  const reader = new GuardController(pc, ownerWallet, ctx.vault, ctx.chain)
  const registered = async (selector: Hex) =>
    reader.getFunctionSchema(selector, ownerWallet.account!.address).then(
      () => true,
      () => false,
    )
  const whitelisted = async (selector: Hex, target: Address) =>
    (await reader.getFunctionWhitelistTargets(selector, ownerWallet.account!.address).catch(() => [] as Address[])).some(
      (t) => t.toLowerCase() === target.toLowerCase(),
    )
  const fns = [
    { sig: SIGS.ensSetText, name: 'ENS_SET_TEXT', actions: anyMeta },
    { sig: SIGS.nameTransfer, name: 'ENS_NAME_TRANSFER', actions: [...anyMeta, ...timeLock] },
    { sig: SIGS.routerExecute, name: 'UNISWAP_EXECUTE', actions: anyMeta },
    { sig: SIGS.erc20Approve, name: 'ERC20_APPROVE', actions: anyMeta },
  ]
  const toRegister = opts.registerFunctions === false ? [] : (await Promise.all(fns.map(async (f) => ((await registered(toFunctionSelector(f.sig))) ? null : f)))).filter((f) => f !== null)
  const wanted: [Hex, Address][] = [
    ...allow.resolvers.map((t) => [SEL.ensSetText, t] as [Hex, Address]),
    ...allow.deedHolders.map((t) => [SEL.nameTransfer, t] as [Hex, Address]),
    ...allow.routers.map((t) => [SEL.routerExecute, t] as [Hex, Address]),
    ...allow.tokens.map((t) => [SEL.erc20Approve, t] as [Hex, Address]),
  ]
  const toWhitelist = (await Promise.all(wanted.map(async ([s, t]) => ((await whitelisted(s, t)) ? null : ([s, t] as [Hex, Address]))))).filter(
    (x): x is [Hex, Address] => x !== null,
  )
  const guardActions = [
    ...toRegister.map((f) => ({
      actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(pc, o.guardDefs, f.sig, f.name, f.actions),
    })),
    ...toWhitelist.map(([s, t]) => ({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(pc, o.guardDefs, s, t) })),
  ]
  let guardTx: Hex = '0x'
  if (guardActions.length > 0) {
    const guardSigned = await ownerSignBatch(
      ctx,
      ownerWallet,
      GC.GUARD_CONFIG_BATCH_META_SELECTOR,
      GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
      guardConfigBatchExecutionParams(pc, o.guardDefs, guardActions as never),
      GC_OPS.CONTROLLER_CONFIG_BATCH,
    )
    const guardRes = await new GuardController(pc, broadcasterWallet, ctx.vault, ctx.chain).guardConfigBatchRequestAndApprove(guardSigned, { from: bcast, gas: 25_000_000n })
    await assertInner(pc, guardRes.hash, ctx.vault)
    guardTx = guardRes.hash
  }
  // Public RPCs are load-balanced: wait until a schema read sees the registrations.
  for (let i = 0; i < 10 && !(await Promise.all(fns.map((f) => registered(toFunctionSelector(f.sig))))).every(Boolean); i++) {
    await new Promise((r) => setTimeout(r, 4000))
  }
  const fp = async (selector: Hex, actions: TxAction[]) => ({
    functionSelector: selector,
    grantedActionsBitmap: bit(...actions),
    handlerForSelectors: await resolveHandlerForSelectors(reader as never, selector),
  })
  const add = async (role: Hex, p: Promise<Awaited<ReturnType<typeof fp>>>) => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(pc, o.rbacDefs, role, await p),
  })
  const R = holdcoRequesterRoleHash
  const B = CORE_ROLE_HASHES.BROADCASTER_ROLE as Hex
  const O = CORE_ROLE_HASHES.OWNER_ROLE as Hex
  // Idempotent: if the role already holds the requester wallet, the role batch already ran.
  const existing = await reader.getAuthorizedWallets(R, ownerWallet.account!.address).catch(() => [] as Address[])
  if (existing.some((w) => w.toLowerCase() === requester.toLowerCase())) return { guardTx, roleTx: '0x' }
  const roleActions = await Promise.all([
    Promise.resolve({ actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(pc, o.rbacDefs, HOLDCO_REQUESTER, 1n) }),
    Promise.resolve({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pc, o.rbacDefs, R, requester) }),
    // requester: SIGN ONLY, and only for setText / swap / approve. Nothing on name transfers.
    add(R, fp(GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, [TxAction.SIGN_META_REQUEST_AND_APPROVE])),
    add(R, fp(SEL.ensSetText, [TxAction.SIGN_META_REQUEST_AND_APPROVE])),
    add(R, fp(SEL.routerExecute, [TxAction.SIGN_META_REQUEST_AND_APPROVE])),
    add(R, fp(SEL.erc20Approve, [TxAction.SIGN_META_REQUEST_AND_APPROVE])),
    // broadcaster (human reviewer): EXECUTE ONLY for the same calls
    add(B, fp(SEL.ensSetText, [TxAction.EXECUTE_META_REQUEST_AND_APPROVE])),
    add(B, fp(SEL.routerExecute, [TxAction.EXECUTE_META_REQUEST_AND_APPROVE])),
    add(B, fp(SEL.erc20Approve, [TxAction.EXECUTE_META_REQUEST_AND_APPROVE])),
    // owner: name transfers only through the time lock (Delayed release)
    add(O, fp(SEL.nameTransfer, [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL])),
  ])
  const roleSigned = await ownerSignBatch(
    ctx,
    ownerWallet,
    RB.ROLE_CONFIG_BATCH_META_SELECTOR,
    RB.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleConfigBatchExecutionParams(pc, o.rbacDefs, roleActions as never),
    RB_OPS.ROLE_CONFIG_BATCH,
  )
  const roleRes = await new RuntimeRBAC(pc, broadcasterWallet, ctx.vault, ctx.chain).roleConfigBatchRequestAndApprove(roleSigned, { from: bcast, gas: 25_000_000n })
  await assertInner(pc, roleRes.hash, ctx.vault)
  return { guardTx, roleTx: roleRes.hash }
}

async function assertInner(pc: PublicClient, hash: Hex, vault: Address) {
  const receipt = await pc.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`tx ${hash} reverted`)
  const outcomes = readInnerOutcomes(receipt as never, { address: vault } as never) as unknown as { statusName?: string }[]
  const bad = outcomes.filter((x) => x.statusName && x.statusName !== 'COMPLETED')
  if (bad.length) throw new Error(`inner execution not COMPLETED in ${hash}: ${JSON.stringify(bad, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
  return { receipt, outcomes }
}

/**
 * Holdco side: sign a governed request. The agent's key can do nothing else. `ttlSeconds` is how long a
 * reviewer has to approve it (the vault refuses it after that: MetaTxExpired).
 */
export async function requestCall(
  ctx: Ctx,
  requesterWallet: WalletClient,
  call: { target: Address; selector: Hex; params: Hex; gasLimit?: bigint },
  ttlSeconds = 3600n,
): Promise<MetaTransaction> {
  const me = requesterWallet.account!.address
  const gc = new GuardController(ctx.publicClient, requesterWallet, ctx.vault, ctx.chain)
  const deadline = await metaTxDeadlineFor(ctx.publicClient as never, ttlSeconds)
  const p = await gc.createMetaTxParams(ctx.vault, GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, deadline as never, 0n, me)
  const unsigned = await gc.generateUnsignedMetaTransactionForNew(
    me,
    call.target,
    0n,
    call.gasLimit ?? 1_000_000n,
    GC_OPS.CONTROLLER_OPERATION,
    call.selector,
    call.params,
    p,
  )
  return new MetaTransactionSigner(ctx.publicClient, requesterWallet, ctx.vault, ctx.chain).signMetaTransactionWithWallet(unsigned)
}

/**
 * The vault's meta-tx nonce for a signer. A signed request carries the nonce it was signed at; once the
 * vault's nonce has moved past it, that request was used (executed or failed) and can never run again.
 */
export async function signerNonce(ctx: Ctx, reader: WalletClient, signer: Address): Promise<bigint> {
  return new GuardController(ctx.publicClient, reader, ctx.vault, ctx.chain).getSignerNonce(signer)
}

/**
 * A signed request as plain JSON (bigints tagged), so it can wait in a review queue such as an HCS topic.
 * Publishing it is safe: only the vault's broadcaster role can submit it, and only before its deadline.
 */
export function metaToWire(signed: MetaTransaction): unknown {
  return JSON.parse(JSON.stringify(signed, (_k, v) => (typeof v === 'bigint' ? { $bigint: v.toString() } : v)))
}
export function metaFromWire(wire: unknown): MetaTransaction {
  return JSON.parse(JSON.stringify(wire), (_k, v) => (v && typeof v === 'object' && typeof v.$bigint === 'string' ? BigInt(v.$bigint) : v)) as MetaTransaction
}

/** Calldata for a resolver setText on an ENSv2 name (the resolver takes the DNS-encoded name). */
export function encodeSetText(dnsName: Hex, key: string, value: string): Hex {
  return encodeAbiParameters([{ type: 'bytes' }, { type: 'string' }, { type: 'string' }], [dnsName, key, value])
}

/**
 * Dry run of the broadcaster submitting a signed request (eth_call, nothing is sent). Null when the vault
 * would execute it, otherwise the vault's error (NoPermission, TargetNotWhitelisted, MetaTxExpired, ...).
 */
export async function simulateApproval(ctx: Ctx, broadcaster: Address, signed: MetaTransaction): Promise<string | null> {
  try {
    await ctx.publicClient.simulateContract({
      address: ctx.vault,
      abi: GuardControllerAbi as unknown as Abi,
      functionName: 'requestAndApproveExecution',
      args: [signed],
      account: broadcaster,
      gas: 10_000_000n,
    } as never)
    return null
  } catch (e) {
    return bloxErrorName(e)
  }
}

/** Reviewer (broadcaster) side: a human approves, the reviewer broadcasts. */
export async function broadcastApproved(ctx: Ctx, broadcasterWallet: WalletClient, signed: MetaTransaction) {
  const res = await new GuardController(ctx.publicClient, broadcasterWallet, ctx.vault, ctx.chain).requestAndApproveExecution(signed, {
    from: broadcasterWallet.account!.address,
    gas: 10_000_000n // the engine spends ~4M on signature checks + tx records before the inner call,
  })
  return assertInner(ctx.publicClient, res.hash, ctx.vault).then((r) => ({ ...r, hash: res.hash }))
}

/**
 * Broadcasts WITHOUT pre-flight simulation, so a request the vault refuses is still mined and the
 * refusal is enforced and recorded on-chain (outer revert, or an inner FAILED record with the error).
 */
export async function broadcastOnChain(ctx: Ctx, broadcasterWallet: WalletClient, signed: MetaTransaction) {
  const res = await new GuardController(ctx.publicClient, broadcasterWallet, ctx.vault, ctx.chain).requestAndApproveExecution(signed, {
    from: broadcasterWallet.account!.address,
    gas: 10_000_000n,
    simulationMode: 'skip',
  })
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: res.hash })
  if (receipt.status !== 'success') return { hash: res.hash, outcome: 'REVERTED (outer)', error: null as string | null }
  const outcomes = readInnerOutcomes(receipt as never, { address: ctx.vault } as never) as unknown as {
    statusName?: string
    failure?: { errorName?: string; message?: string }
  }[]
  const o = outcomes.at(-1)
  return { hash: res.hash, outcome: o?.statusName ?? 'UNKNOWN', error: o?.failure?.errorName ?? o?.failure?.message ?? null }
}

/** Owner: Delayed release (time-locked) of a name transfer. Returns the PENDING tx. */
export async function requestDelayedTransfer(
  ctx: Ctx,
  ownerWallet: WalletClient,
  call: { deedHolder: Address; params: Hex },
) {
  const gc = new GuardController(ctx.publicClient, ownerWallet, ctx.vault, ctx.chain)
  const res = await gc.executeWithTimeLock(call.deedHolder, 0n, SEL.nameTransfer, call.params, 800_000n, GC_OPS.CONTROLLER_OPERATION, {
    from: ownerWallet.account!.address,
    gas: 10_000_000n // the engine spends ~4M on signature checks + tx records before the inner call,
  })
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: res.hash })
  return { hash: res.hash, receipt, outcomes: readInnerOutcomes(receipt as never, { address: ctx.vault } as never) }
}

const ERROR_ABIS: Abi[] = [EngineBloxAbi, GuardControllerAbi, RuntimeRBACAbi, BasicAccountAbi].map((a) =>
  (a as unknown as Abi).filter((x) => x.type === 'error'),
)

/** Names a Bloxchain revert (TargetNotWhitelisted, NoPermission, ...) from a viem error or raw data. */
export function bloxErrorName(e: unknown): string {
  const obj = e as { message?: string; shortMessage?: string; cause?: unknown } | null
  const m =
    typeof obj?.message === 'string'
      ? `${obj.message}\n${(obj.cause as { message?: string } | undefined)?.message ?? ''}`
      : JSON.stringify(e, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  const named = /"errorName":"([A-Za-z0-9]+)"/.exec(m) ?? /Error: ([A-Z][A-Za-z0-9]+)\(/.exec(m)
  if (named) return named[1]!
  const raw = /signature:\s*\n?\s*(0x[0-9a-fA-F]{8,})/.exec(m)?.[1] ?? /(0x[0-9a-fA-F]{8,})/.exec(m)?.[1]
  if (raw) {
    for (const abi of ERROR_ABIS) {
      try {
        const d = decodeErrorResult({ abi, data: raw as Hex })
        return `${d.errorName}(${(d.args ?? []).map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(',')})`
      } catch {}
    }
    // only the selector is known (no args in the message): look it up by selector
    for (const abi of ERROR_ABIS) {
      for (const x of abi) {
        if (x.type !== 'error') continue
        const sig = `${x.name}(${x.inputs.map((i) => i.type).join(',')})`
        if (toFunctionSelector(sig) === raw.slice(0, 10).toLowerCase()) return sig
      }
    }
    return `unknown revert ${raw.slice(0, 10)}`
  }
  return m.split('\n')[0]!
}

/** Time-locked requests waiting for release (Delayed release), with status and release time. */
export async function pendingTimeLocks(ctx: Ctx, reader: WalletClient) {
  const gc = new GuardController(ctx.publicClient, reader, ctx.vault, ctx.chain)
  const me = reader.account!.address
  const ids = await gc.getPendingTransactions(me)
  const STATUS = ['UNDEFINED', 'PENDING', 'EXECUTING', 'PROCESSING_PAYMENT', 'COMPLETED', 'FAILED', 'CANCELLED']
  return Promise.all(
    ids.map(async (id) => {
      const r = (await gc.getTransaction(id, me)) as unknown as { txId: bigint; releaseTime: bigint; status: number; params?: { target?: Address } }
      return { txId: r.txId, status: STATUS[r.status] ?? String(r.status), releaseTime: Number(r.releaseTime), target: r.params?.target }
    }),
  )
}

/** `.bloxmeta.json` (Bloxchain portable signed meta-tx) for the Platform's Import signed file. Bearer instrument: never put it in a URL. */
export function toBloxmeta(signed: MetaTransaction, ctx: Ctx, presentation: { title: string; summary: string }) {
  const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))
  const m = signed as unknown as { params?: { signer?: Address; deadline?: bigint }; txRecord?: { txId?: bigint } }
  return {
    format: 'bloxchain/portable-signed-meta-tx',
    version: 1,
    exportedAt: new Date().toISOString(),
    presentation: { ...presentation, operationName: 'CONTROLLER_OPERATION', workflowPath: 'requestAndApproveExecution', signerRole: HOLDCO_REQUESTER },
    context: {
      chainId: ctx.chain.id,
      verifyingContract: ctx.vault,
      signer: m.params?.signer,
      txId: m.txRecord?.txId?.toString(),
      deadline: m.params?.deadline?.toString(),
    },
    payload: json(signed),
  }
}
