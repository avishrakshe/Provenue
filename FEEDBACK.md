# Builder feedback

Collected while building Provenue (ETHGlobal Agentic Markets, December 2026). Everything below happened during this build, and each item links to the code that hit it.

## Bloxchain (`@bloxchain/sdk` 2.0.2 + `@bloxchain/contracts` 2.0.0, official catalog `createx-v1.1.0`, Sepolia)

**What we built.** Holdco's ENS names and treasury sit in a BasicAccount minted from the official BasicFactory. A custom `HOLDCO_REQUESTER` role holds only `SIGN_META_REQUEST_AND_APPROVE`. A human-run broadcaster executes, and name transfers go through the owner's time lock. Code: [`packages/vault/src/bloxchain.ts`](packages/vault/src/bloxchain.ts), end-to-end flow: [`scripts/vault-fork-demo.ts`](scripts/vault-fork-demo.ts).

### What worked well
- **The official catalog.** `resolveOfficialNetwork` → `getOfficialBasicMint` → `basicFactorySendGasLimit` let us mint without copying a single address. The Sepolia gas overlay (`sendWithGasLimit` = 100M for the ~77M-gas mint) saved us from a confusing out-of-gas.
- **Clear on-chain errors.**
  - `NoPermission` when the requester tried a name transfer.
  - `TargetNotWhitelisted(address,bytes4)` when it targeted a non-allowlisted resolver.
  - Both are exactly the "allowed vs rejected" story a governed agent needs.
- **`resolveHandlerForSelectors`.** It fixed our grants after we hit `HandlerForSelectorMismatch` (see below).
- **`readInnerOutcomes` / `waitForTransactionAndAssertInner`.** They separate "the outer tx succeeded" from "the inner call completed" cleanly.

### Friction and bugs we hit
1. **BasicAccount cannot hold ERC-1155 tokens.**
   - `supportsInterface(0x4e2312e0)` is `false`, and `onERC1155Received` reverts `NotSupported()`.
   - ENSv2 names are ERC-1155 tokens, and both the registry mint and `safeTransferFrom` (even ENSv2's `unsafeTransfer`) run the acceptance check, so a Bloxchain account cannot own an ENSv2 name directly.
   - We added a tiny vault-controlled `ProvenueDeedHolder` ([`contracts/sepolia/src/ProvenueDeedHolder.sol`](contracts/sepolia/src/ProvenueDeedHolder.sol)).
   - *Request:* an opt-in ERC-1155/ERC-721 receiver on BasicAccount, gated by policy, or a documented holder pattern.
2. **`HandlerForSelectorMismatch` when granting the handler selector itself.**
   - The docs and examples show `handlerForSelectors: [REQUEST_AND_APPROVE_EXECUTION_SELECTOR]`.
   - Functions registered with `encodeRegisterFunction`, and `requestAndApproveExecution` itself, carry a `0x00000000` handler marker in their schema, so the grant reverted inside the batch (`schema: 0x00000000, permission: 0xde0df793`).
   - `resolveHandlerForSelectors(reader, selector)` fixes it. *Request:* make it the documented default and the first-steps example.
3. **Time lock minimum is not obvious from the SDK.** `cloneBlox` with `timeLockPeriodSec: 60n` reverts with a bare `OperationFailed()`. The docs mention 1–90 days elsewhere. *Request:* a named error such as `TimeLockOutOfRange(min,max)`.
4. **Error decoding.**
   - The SDK's thrown objects are not `instanceof Error`.
   - `TargetNotWhitelisted(address,bytes4)` only decodes against `EngineBlox.abi.json`, not the GuardController ABI that viem uses for the call, so viem prints "unable to decode signature 0x1fe7e0ac".
   - We now decode against EngineBlox + GuardController + RuntimeRBAC + BasicAccount. *Request:* include the library errors in each contract ABI the SDK passes to viem.
5. **Docs conflicts we had to resolve by reading `dist/*.d.ts`:**
   - import path `@bloxchain/sdk` vs `@bloxchain/sdk/typescript`
   - `createMetaTxParams` takes a duration (BaseStateMachine) vs an absolute deadline (core.security types)
   - `waitForTransactionAndAssertInner` is both a free function and a method
   - `signMessage({ raw })` (EIP-191) vs `signMetaTransactionWithWallet` (typed data); the latter is right
6. **Pinning.** The changelog lists sdk 2.0.2 with contracts 2.0.0 but states no explicit pin. The SDK's `peerDependencies` (`@bloxchain/contracts ^2.0.0`) was the clearest signal. *Request:* a one-line compatibility table.
7. **`.bloxmeta.json`.** The format is documented, but no SDK writer exists, so we wrote `toBloxmeta()`. *Request:* `exportSignedFile(signed, presentation)` in the SDK.

### Feedback form
- [ ] Bloxchain Builder Feedback Form submitted with repo URL + link to this file (TODO before submission).

## Uniswap (Trading API + Universal Router, Sepolia)

**What we built.** Holdco asks `/check_approval`, `/quote` and `/swap` for WETH→USDC on chain 11155111 with an explicit `x-universal-router-version` header. The returned calldata becomes a Bloxchain governed request, so the agent never broadcasts. Only the allowlisted Universal Router target executes; a different router reverts `TargetNotWhitelisted`. Code: [`packages/vault/src/uniswap.ts`](packages/vault/src/uniswap.ts).

### Notes
- **Explicit header.** The required `x-universal-router-version` header is easy to miss; we pin it as a constant.
- **Our own bugs, caught with the official `swap-integration` skill:** we first wrapped the quote as `{ quote }` in `/swap` (the API wants the quote response spread into the body, with `permitData`/`permitTransaction` stripped), and sent numeric `tokenInChainId`. Both are fixed. A runtime schema hint naming the offending field would save the next builder this.
- **Smart accounts and approvals.** For a smart-account swapper that cannot sign Permit2 messages, the legacy approval path (approve the Universal Router) plus CLASSIC routing is the right combination. This was only clear from the skill, not the API reference.
- **No `swapper` override.** The API assumes `swapper` is the account that will submit. For smart accounts (Bloxchain, Safe) the swapper is the account but the broadcaster sends the tx. A documented "smart account swapper" mode with an explicit `recipient` would help.
- **Liquidity.** Sepolia WETH/USDC quote liquidity is thin; results are recorded in NOTES.md after live runs.
