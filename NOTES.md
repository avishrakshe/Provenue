# NOTES: verify-first answers and doc-vs-prompt decisions

Where official docs and the build prompt disagreed, the docs won. Each decision is recorded here.

## Environment
- Working copy is `D:\project1\Provenue` (the session started there), not `D:\dev\Provenue`. Tabula reference clone: `D:\dev\_ref\Tabula` (read only).
- Windows Application Control blocks `forge.exe` and `biome.exe` on this machine. Foundry runs from WSL Ubuntu (`~/.foundry/bin/forge`, v1.8.3) against the repo on `/mnt/d`.

## 1. Both Hedera tracks with one project?
- The prize page lists Most Profitable Agent and Smartest DeFi Agent as separate tracks, each with its own requirements. Plan: Auditor → Most Profitable, Holdco → Smartest DeFi. TODO: confirm on the submission form that one project can select both.

## 2. ENSv2 on Sepolia
- Deployments come from https://docs.ens.domains/learn/deployments ("Sepolia (ENSv2)" table). `scripts/gen-ens-deployments.ts` scrapes them into `packages/ens/src/deployments.generated.ts` (40 contracts). App code imports only that file.
  - Universal Resolver (proxy): `UpgradableUniversalResolverProxy`
  - Registry and registrar: `ETHRegistry`, `ETHRegistrar`
  - Resolver template: `PermissionedResolverImpl`
  - Factory: `VerifiableFactory`
- **The deployed Sepolia ENSv2 (contracts-v2 @ `5026725d`) differs from the `main` branch. The docs describe the deployed version, and we follow it.** ABIs are vendored from `contracts/deployments/sepolia/*.json` at that commit into `packages/ens/abi`.
  - **Resolver:** `grantSetterRoles(bytes setter, address account)`. The resource is `keccak256(key)` for text/data and `keccak256(abi.encodePacked(coinType))` for addresses, so roles are per **resolver instance + record argument**, not per name. That is why each listing gets its own resolver.
  - **Setters are name-based (DNS-encoded):** `setText(bytes name,string key,string value)`, `setData(bytes name,string key,bytes value)`, `setAddress(bytes name,uint256 coinType,bytes addr)`.
  - **`initialize((address account,uint256 roleBitmap)[] grants, bytes[] calls)`.** Role bits: SET_ADDRESS 1<<0, SET_TEXT 1<<4, SET_CONTENTHASH 1<<8, SET_ABI 1<<12, SET_INTERFACE 1<<16, SET_NAME 1<<20, SET_DATA 1<<24, LINK 1<<28; admin = role<<128.
  - **Registry:** has `TransferUnsafeWithMultipleAssignees`, `unsafeTransfer`, `getTokenId`, `grantRoles`/`revokeRoles` (ROLE_SET_RESOLVER 1<<24, ROLE_SET_SUBREGISTRY 1<<20, ROLE_CAN_TRANSFER_ADMIN (1<<28)<<128).
  - **ETHRegistrar:** commit/reveal, `register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)`. MIN_COMMITMENT_AGE 60 s, MAX 86400 s, MIN_REGISTER_DURATION 28 days. Pay with Sepolia MockUSDC (accepted by the oracle; `mint` is public).
  - **VerifiableFactory:** `deployProxy(impl, salt, initData) returns (address)`.
  - `provenue.eth` was available on 2026-12-05 (`scripts/ens-probe.ts`).
- **Fork-proven** (`contracts/sepolia`, `forge test` against the real Sepolia ENSv2 deployment):
  - custody listing with its own resolver, payment address = escrow through the Universal Resolver
  - seller allowed to update `agent-endpoint[x402]`, but `setAddress`, `payment-preference` and undelegated keys revert
  - release revokes delegations first, then hands over admin and the name; refund returns the name to the seller
  - a role change regenerates the token id (STALE)
  - `TransferUnsafeWithMultipleAssignees` fires when others hold roles

## 3. ENSIP specs (fetched 2026-12-05, all drafts)
- **ERC-7930 v1:** `0x0001 | chainType(2) | refLen(1) | ref | addrLen(1) | addr`; eip155 = `0x0000`.
  - The codec is checked against the spec's Example 1 and Example 3 vectors.
  - **Hedera decision:** Hedera is addressed as `eip155:295` (mainnet) or `eip155:296` (testnet), because CAIP-350 has no Hedera CASA entry on the ERC-7930 page.
  - HTS tokens use their long-zero EVM address; USDC `0.0.456858` → `0x…06f89a`.
- **ENSIP-31:** `payment-preference` is an ENSIP-24 **data** record holding concatenated ERC-7930 entries. A native asset is a chain identifier with a zero-length address. Checked against the spec example.
- **ENSIP-25:** text key `agent-registration[<7930 registry>][<agentId>]` with value `"1"`. Checked against the spec example.
- **ENSIP-26:** text keys `agent-context` and `agent-endpoint[<protocol>]` (mcp / a2a / web; other protocols allowed). We also publish `agent-endpoint[x402]`.
- **ENSIP-28:**
  - Data record `accounts[<chainId>]` = `abi.encode(address...)`.
  - Proof record `accounts[<chainId>][<0xaccount>]` = `abi.encode(uint256 expiresAt, bytes sig)`.
  - The signature is EIP-712 `Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)` under domain `{name:"ENS Name Owned Accounts",version:"1",chainId}`.
  - The type hash is checked against the spec in tests.

## 4. Hedera x402
- **USDC:** mainnet `0.0.456858`, testnet `0.0.429274`. Both verified on the mirror nodes ("USD Coin", 6 decimals).
- **Facilitators:** `GET https://api.blocky402.com/supported` lists `exact` on `hedera:mainnet` (fee payer `0.0.10571514`). `https://x402.org/facilitator/supported` lists `exact` on `hedera:testnet` (fee payer `0.0.9185802`).
- **`upto`:** not offered on Hedera by either facilitator; only on `eip155:84532`. So `POST /v1/audit/deep` uses a **tiered exact price** ($0.50) instead of `upto`.
- **SDK:** `@x402/hedera` 2.33.0 pins `@hiero-ledger/sdk` 2.90.1. We pin the same version everywhere to avoid duplicate SDK instances, as the package README warns.
- **Booking:** revenue is booked in `x402ResourceServer.onAfterSettle`, which carries the settled `transaction` and `payer`. Policy checks run in `x402Client.onBeforePaymentCreation`, before anything is signed.

### Network decision (2026-12-05)
- **All Hedera flows run on testnet.** Mainnet is only an extra point on the Most Profitable prize page (https://ethglobal.com/events/agenticmarkets/prizes/hedera), and the team chose not to pursue it.
- **Blocky402 testnet facilitator:** `https://api.testnet.blocky402.com`. It offers `exact` on `hedera:testnet` (fee payer `0.0.7162784`; transferExecutor executors listed) and the `bazaar` extension.
- **Discovery:** our routes declare the bazaar discovery extension, so other agents find the Auditor in Blocky402's catalogue (`GET /discovery/resources`). This covers "discoverable through a directory".
- **Testnet sellers the Auditor pays** are other teams' agents in that bazaar:
  - rhizo chat completions: USDC 3000 units = $0.003, payTo `0.0.11716689`
  - usevouch HBAR-USDC price: USDC 5000 units = $0.005, payTo `0.0.11726403`
  - also listed: oracle7.lien.eth quote (1 HBAR), agentbadge (HBAR)
- **Prize page facts:**
  - Most Profitable and Smartest DeFi are separate tracks.
  - Testnet qualifies for both.
  - Revenue must come from non-builder counterparties.
  - The demo video may run up to 5 minutes for Hedera; the ETHGlobal overall limit of 2–4 minutes still applies.

## 5. Hedera Schedule Service (HIP-1215)
- `0x16b`: `scheduleCall(address to,uint256 expirySecond,uint256 gasLimit,uint64 value,bytes callData) returns (int64,address)`, selector `0x6f5bfde8`; SUCCESS = 22.
- The calling contract pays, so the escrow is funded with HBAR at deploy.
- TODO: confirm HIP-1215 is enabled on testnet and mainnet at deploy time. The escrow emits `FinalizeScheduleFailed` and stays finalizable by anyone if scheduling is unavailable.

## 6. External x402 sellers the Auditor pays (not ours)
Discovered via the Blocky402 bazaar (`GET https://api.blocky402.com/discovery/resources`):
- `https://api.rhizo.reza.dev/v1/chat/completions`: OpenAI-compatible inference, about $0.005 per call in HBAR, `paymentFlow: upfront`, payTo `0.0.10976418`.
- `https://usevouch.fly.dev/v1/price`: HBAR-USDC price feed, 5000 units of USDC ($0.005), payTo `0.0.10976861`.

## 7. Bloxchain / Uniswap
- `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0 are on npm.
- TODO: confirm both sit on the same Protocol release, read `official-deployed-addresses.json` for Sepolia, and the custom role grant flow.
- TODO: Uniswap Universal Router on Sepolia; WETH/USDC quote liquidity.

## Design decisions
- **One escrow contract per listing (`ProvenueEarnout`).** x402 payments are plain HTS transfers with no calldata, so a shared contract cannot attribute customer revenue to a listing. Per-listing contracts make window revenue = `balance − deposit`.
- **HCS is the Auditor's database.** Book rows, Merkle anchors and full signed reports are HCS messages; the server is stateless and reads everything back from the mirror node. `GET /v1/audit/:id` takes the HCS sequence number.
- **Presumed owner.** The account that created or first funded the subject joins the related set unless it is a hub (≥20 counterparties in its first history page). This catches the common "owner funds sybil customers" pattern even when nothing was declared.
- **Live finding from the keyless dry run** (`scripts/audit-dry-run.ts 0.0.10976861`, a real x402 seller):
  - One payer was flagged `FRESH_SINGLE_PURPOSE`: created 0.4 h before paying, with no other counterparties.
  - Known limitation: every inbound transfer counts as a payment. An owner top-up from an old, busy wallet can count as revenue. A planned refinement tags transfers whose fee payer is a known x402 facilitator as `x402` revenue and reports `direct` transfers separately.
