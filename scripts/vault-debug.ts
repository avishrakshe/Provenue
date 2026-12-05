/** Debug: simulate the vault's inner guard-config batch on live Sepolia to see the revert reason. */
import {
  encodeAddTargetToWhitelist,
  encodeRegisterFunction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardConfigActionType,
  guardConfigBatchExecutionParams,
  TxAction,
} from '@bloxchain/sdk'
import { bloxErrorName, officialSepolia, SEL, SIGS } from '@provenue/vault'
import { type Address, concatHex, createPublicClient, http, type PublicClient } from 'viem'
import { sepolia } from 'viem/chains'
import { loadEnv } from './env'

loadEnv()
const vault = process.argv[2] as Address
const holder = process.argv[3] as Address
const resolver = process.argv[4] as Address
const pc = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) }) as PublicClient
const o = officialSepolia()
const anyMeta = [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE]
const timeLock = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL]
const reg = (sig: string, name: string, actions: TxAction[]) => ({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(pc, o.guardDefs, sig, name, actions) })
const wl = (selector: `0x${string}`, target: Address) => ({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(pc, o.guardDefs, selector, target) })
const sets: [string, unknown[]][] = [
  ['register setText', [reg(SIGS.ensSetText, 'ENS_SET_TEXT', anyMeta)]],
  ['register transferName', [reg(SIGS.nameTransfer, 'ENS_NAME_TRANSFER', [...anyMeta, ...timeLock])]],
  ['register execute', [reg(SIGS.routerExecute, 'UNISWAP_EXECUTE', anyMeta)]],
  ['register approve', [reg(SIGS.erc20Approve, 'ERC20_APPROVE', anyMeta)]],
  ['whitelist resolver (needs setText registered)', [reg(SIGS.ensSetText, 'ENS_SET_TEXT', anyMeta), wl(SEL.ensSetText, resolver)]],
  ['whitelist holder', [reg(SIGS.nameTransfer, 'ENS_NAME_TRANSFER', [...anyMeta, ...timeLock]), wl(SEL.nameTransfer, holder)]],
]
for (const [label, actions] of sets) {
  const data = concatHex([GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, guardConfigBatchExecutionParams(pc, o.guardDefs, actions as never)])
  try {
    const r = await pc.call({ account: vault, to: vault, data, gas: 30_000_000n })
    console.log(`${label}: OK ${r.data?.slice(0, 20) ?? ''}`)
  } catch (e) {
    console.log(`${label}: REVERT ${bloxErrorName(e)}`)
  }
}
// FULL BATCH estimate
{
  const all = [reg(SIGS.ensSetText, 'ENS_SET_TEXT', anyMeta), reg(SIGS.nameTransfer, 'ENS_NAME_TRANSFER', [...anyMeta, ...timeLock]), reg(SIGS.routerExecute, 'UNISWAP_EXECUTE', anyMeta), reg(SIGS.erc20Approve, 'ERC20_APPROVE', anyMeta), wl(SEL.ensSetText, resolver), wl(SEL.nameTransfer, holder)]
  const data = concatHex([GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, guardConfigBatchExecutionParams(pc, o.guardDefs, all as never)])
  for (const g of [8_000_000n, 15_000_000n, 30_000_000n]) {
    try { await pc.call({ account: vault, to: vault, data, gas: g }); console.log(`full batch with gas ${g}: OK`) } catch (e) { console.log(`full batch with gas ${g}: REVERT ${bloxErrorName(e)}`) }
  }
  console.log('estimateGas:', await pc.estimateGas({ account: vault, to: vault, data }).catch((e) => bloxErrorName(e)))
}
