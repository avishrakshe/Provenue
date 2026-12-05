# Builder feedback

Collected while building Provenue (ETHGlobal Agentic Markets, December 2026). Everything below happened during this build, and each item links to the code that hit it.

## Bloxchain (`@bloxchain/sdk` 2.0.2 + `@bloxchain/contracts` 2.0.0, official catalog `createx-v1.1.0`, Sepolia)

**What we built.** Holdco's ENS names and treasury sit in a BasicAccount minted from the official BasicFactory. A custom `HOLDCO_REQUESTER` role holds only `SIGN_META_REQUEST_AND_APPROVE`. A human-run broadcaster executes, and name transfers go through the owner's time lock. Code: [`packages/vault/src/bloxchain.ts`](packages/vault/src/bloxchain.ts). In the running product ([`apps/holdco/src/deeds.ts`](apps/holdco/src/deeds.ts)) Holdco checks the names the vault owns every 15 minutes, signs a request when a record is wrong and queues it on HCS; a person reviews it with [`apps/holdco/src/review.ts`](apps/holdco/src/review.ts) (`pnpm vault:review`). End-to-end on a fork: [`scripts/vault-fork-demo.ts`](scripts/vault-fork-demo.ts).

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
8. **Queuing signed requests for a person.** An agent that signs while a human approves later needs to store the signed meta-transaction somewhere. `MetaTransaction` is full of `bigint`s, so it does not survive `JSON.stringify`, and we wrote a tagged round-trip (`metaToWire` / `metaFromWire`). *Request:* an SDK serializer, ideally the same one `.bloxmeta.json` uses.
9. **One open request per signer.** Signed requests carry the signer's nonce (and the next tx id), so a second request signed before the first is approved collides with it. We keep one request open at a time and treat "vault nonce > request nonce" as "used". *Request:* say this in the meta-transaction docs, with the recommended pattern for queues.
10. **Dry-running an approval.** Before a person approves, we `simulateContract` `requestAndApproveExecution` as the broadcaster, so the reviewer sees "the vault would execute it" or the exact refusal. *Request:* a `simulateApproval(signed)` helper; it is the most useful thing a review UI can show.
11. **`metaTxDeadlineFor` is great.** It made a 7-day review window reliable without reasoning about stale block timestamps.
