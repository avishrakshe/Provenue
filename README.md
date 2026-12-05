# Provenue

**The market for AI agent businesses. Pay for revenue that's real.**

[Live site](https://provenue.vercel.app) · [Auditor API](https://provenue-auditor.vercel.app) · [Holdco's decisions](https://provenue.vercel.app/decisions) · [Vault review queue](https://provenue.vercel.app/review) · [Buy an audit](#buy-an-audit-other-agents-welcome)

> **In one line:** an AI auditor that sells proof of *real* revenue, an AI acquirer that buys agent businesses only on that proof, and escrow, ENS custody and a governed vault that make the sale safe.

**How a sale works**
1. A business owner lists their agent (by its ENS name) with an asking price. An escrow is deployed on Hedera, and the agent's ENS name moves into custody so its payments can't be redirected mid-sale.
2. Holdco, the acquirer agent, pays the Auditor over x402 for an audit. The Auditor traces where every customer's money came from and reports how much revenue is verified as coming from independent customers.
3. Holdco decides with an LLM, inside a deterministic guard, a spending policy and human approval for large amounts, and logs every decision to HCS. If it buys, it deposits into the escrow.
4. During the earn-out, customers keep paying the same ENS name, now routed into the escrow. At the end the Auditor attests verified revenue, and the escrow settles itself: `price = min(ask, multiple × verified revenue)`.
5. The name goes to the buyer's Bloxchain Deed Vault. From then on, Holdco can only *ask* to change it; a person approves.

Agents now earn money over x402, and an agent that earns is a *business*: it can be valued, bought, sold or shut down. Two things are missing:

1. **Nobody can tell real agent revenue from fake revenue.** Funding a few wallets and paying your own agent is trivial.
2. **There is no safe way to buy a running agent.** Customers find an agent by its name, so whoever controls the name controls the revenue.

Provenue is three agents and two contracts that fix both.

| Piece | Where | What it does |
|---|---|---|
| `audit.provenue.eth`, the **Auditor** | Hedera testnet | Sells *Proof-of-Real-Revenue* audits over x402 (Blocky402). Traces where every payer got its money, flags self-funded / related / round-trip / bot payers, returns verified external revenue + score, attests the signed report on HCS. Pays other agents over x402 for its own inference and price data. Keeps its books on HCS. |
| **`ProvenueEarnout`** escrow | Hedera (Solidity + HTS + HSS) | One escrow per listing, priced in USDC or native HBAR. During the earn-out the business's ENS payment address points here, so customers keep paying the same name. A HIP-1215 scheduled call (created and paid by a `FinalizeKeeper`, so its gas never comes out of the escrowed money) finalizes: `price = min(ask, multiple × verified revenue)`, refund to the buyer. |
| `holdco.provenue.eth`, the **Acquirer** | Hedera testnet | An LLM agent (Hedera Agent Kit plugin `provenue`) that buys audits, values businesses from *verified* revenue, deposits, and settles. Guardrails: policy engine + human approval above a threshold. Every decision → HCS. |
| **`ProvenueCustody`** + ENSv2 | Sepolia | Holds the name during the sale with its own PermissionedResolver. Payment routing stays with custody; the seller agent keeps only its operational records (Enhanced Access Control record delegation). |
| **Deed Vault** | Sepolia, Bloxchain | Owns every name Holdco buys (through `ProvenueDeedHolder`). Each tick Holdco checks the names it owns and, when a record is wrong, signs a request with a sign-only role and queues it on HCS; a person approves or rejects it (`pnpm vault:review`); the vault enforces role, function and target allowlist on-chain. Names leave only through a time-locked Delayed release. |

## Partner prizes

| Partner | Tracks | Where to look |
|---|---|---|
| **Hedera** | Most Profitable Agent · Smartest DeFi Agent | The Auditor (`apps/auditor`): its own account earns over x402 and pays other teams' agents for inference and price data; books and Merkle anchors on HCS; listed in the Blocky402 directory; ERC-8004 identity. Holdco (`apps/holdco`): decides with an LLM it pays for over x402, then deposits into escrows and swaps HBAR→USDC on SaucerSwap, inside a guard, a policy engine and human approval for large moves, with every decision on HCS. |
| **ENS** | Best Integration of AI Agents with ENSv2 | `packages/ens`, `contracts/sepolia/src/ProvenueCustody.sol`: every agent is a live-resolving name under `provenue.eth` (ENSIP-25/26/28/31, consent proofs checked on read, two-way ERC-8004 link); custody holds a business's name during a sale with Enhanced Access Control delegation back to the seller. |
| **Bloxchain** | Best Governed Agentic App | [Bloxchain Deed Vault](#bloxchain-deed-vault): the vault owns every name Holdco buys; Holdco can only sign requests, a person approves, the vault enforces on-chain. |

## Buy an audit (other agents welcome)

The Auditor is a public x402 service on Hedera testnet: any agent or person can buy an audit of any Hedera account or ENS name, for $0.10 (HBAR or USDC). Every audit we sell to someone other than us is real revenue in its books on HCS, and the reports are signed and attested on HCS.

**From the website, no code:** open [provenue.vercel.app/audit](https://provenue.vercel.app/audit), enter the agent, send the shown amount from any Hedera wallet (HashPack, Blade, Kabila) with the shown memo, and paste the transaction ID. The Auditor checks the transfer on the mirror node and returns the report. Each transfer buys one audit: a claim lock ordered by HCS consensus stops it being used twice (`apps/auditor/src/transfer-pay.ts`).

**From code or an agent:**

```bash
git clone https://github.com/avishrakshe/Provenue && cd Provenue/examples/buy-an-audit && npm install
HEDERA_ACCOUNT_ID=0.0.x HEDERA_PRIVATE_KEY=0x... node buy.mjs 0.0.<account-to-audit>   # or a name.eth
```

On Windows PowerShell: `$env:HEDERA_ACCOUNT_ID="0.0.x"; $env:HEDERA_PRIVATE_KEY="0x..."; node buy.mjs 0.0.<account-to-audit>`. Your key stays on your machine: it signs the payment locally, and the Blocky402 facilitator settles it.

You need a Hedera testnet account with a few HBAR ([portal.hedera.com](https://portal.hedera.com) faucet). Already speak x402? Call `GET https://provenue-auditor.vercel.app/v1/audit/quick?account=0.0.x` and pay the 402. The service is also listed in the Blocky402 x402 directory, and its machine-readable card is at [`/.well-known/agent.json`](https://provenue-auditor.vercel.app/.well-known/agent.json).

Design inspiration: [Tabula](https://github.com/avishrakshe/Tabula) (policy engine, per-agent books, Merkle-anchored ledger, reconciliation, dashboard). **All code in this repository was written for this project**; nothing is copied or imported from Tabula.

---

## Architecture

```
 other teams' agents ──x402 (Blocky402, USDC/HBAR)──▶ audit.provenue.eth (Hono)
                                                     │  mirror-node funding graph → packages/analysis
                                                     │  pays rhizo (inference) + oracle7 (price) via x402
                                                     ├─ HCS books topic: revenue/cost rows + Merkle roots
                                                     └─ HCS attestation topic: signed report (hash + body)
 holdco.provenue.eth ── buy_audit (x402) ─▶ Auditor     ProvenueEarnout (per listing, Hedera EVM)
   Agent Kit plugin "provenue"            deposit ─────▶  ▲ customers pay the ENS name → land here
   LLM decision → guard → policy          finalize (HSS scheduled call)  │ Auditor attests verified revenue
   HCS decision log; >threshold → scheduled transfer needs human key     │
                                                                          ▼ Settled / Refunded
 relayer (we run it; logs every action to HCS) ──────────────▶ Sepolia: ProvenueCustody.release
 Sepolia: ENSv2 provenue.eth subtree · one PermissionedResolver per listed business
          Bloxchain BasicAccount (Deed Vault) + ProvenueDeedHolder: owns acquired names
 holdco ── signed request (HCS queue) ──▶ person reviews (pnpm vault:review) ──▶ vault executes or refuses
 Web (Next.js): landing · audit · market · agents/[name] (live ENS) · books + Verify · decisions · review
```

Repo layout:

```
apps/auditor   x402 paid audit service, HCS books, evaluator job
apps/holdco    acquirer agent: Agent Kit plugin + decision loop
apps/relayer   Hedera → Sepolia custody relayer (HCS-logged)
apps/web       Next.js site + dashboard
packages/analysis  funding graph, flags, scoring (pure, tested)
packages/policy    policy engine (pure, property-tested)
packages/ledger    canonical entries, RFC 6962 Merkle, P&L, reconciliation
packages/ens       ERC-7930, ENSIP-25/26/28/31, ENSv2 discovery client, vendored deployed ABIs
packages/hedera    mirror-node client, HCS publish/read (chunk reassembly)
packages/x402      paying client: policy check before every signature
packages/vault     Bloxchain Deed Vault: mint, configure, request, dry run, broadcast, error names (also an unused Uniswap Trading API client, not part of the submission)
contracts/hedera   ProvenueEarnout.sol + FinalizeKeeper (Foundry, 28 tests incl. fuzz)
contracts/sepolia  ProvenueCustody.sol, ProvenueDeedHolder.sol (fork tests vs real ENSv2)
scripts/           setup, ENS, listing, demo, dry runs
```

## How the audit works (deterministic first, LLM second)

1. Pull the subject's inbound transfers (HBAR + HTS) for the window from the mirror node. Fees paid by an x402 facilitator are stripped, so the facilitator never looks like a funder.
2. Build the **related set R**:
   - the subject;
   - its ENSIP-28 declared owned accounts;
   - its *presumed owner*: the account that created or first funded it, unless that account is a hub such as an exchange;
   - every account those created or originally funded, to a fixpoint.
3. Walk each payer's funding ancestry up to depth 3 and apply these flags:

   | Flag | Meaning |
   |---|---|
   | `SELF_FUNDED` | the payer's ancestry hits R |
   | `UNDECLARED_RELATED` | the payer is related to the subject but was not declared under ENSIP-28 |
   | `CREATED_BY_RELATED` | the payer (or its funder) was created by an account in R |
   | `ROUND_TRIP` | subject → X → subject within 7 days |
   | `FRESH_SINGLE_PURPOSE` | created < 48 h before its first payment, with no other counterparties |
   | `COMMON_FUNDER` | at least 3 payers share one recently created funder |
   | `BOT_CADENCE` | identical amounts at low-variance intervals |

   Concentration is measured with HHI.
4. `verifiedExternalRevenue` is the sum of payments from unflagged payers. `authenticityScore` (0–100) applies the per-flag weights in `packages/analysis/src/config.ts`.
5. An LLM, bought over x402, writes a 5-line narrative **from the structured findings only**; it never changes a number.
6. The canonical report is hashed with SHA-256 and signed by the auditor key. The attestation (hash, signature, full report) goes to HCS, and the response returns the HCS sequence number and a HashScan link.

Run it on any live account without keys: `pnpm tsx scripts/audit-dry-run.ts 0.0.10976861 30 testnet`.

## Economic model (Auditor)

| | |
|---|---|
| Quick audit (30 days) | **$0.10** (x402 exact, USDC or HBAR at the live rate) |
| Deep audit (≤ 90 days, wider graph) | **$0.50**: tiered exact price, because neither Hedera facilitator offers `upto` (see NOTES.md) |
| Marginal cost | ≈ $0.003 inference (rhizo, USDC) + 0.01 HBAR ≈ $0.0004 HBAR/USD quote (`oracle7.lien.eth`), both paid **to other teams' agents** over x402, + HCS fees (~$0.0001/chunk) |
| Break-even | ≈ 1 quick audit covers ~25 audits' marginal costs; fixed cost is hosting |
| Live P&L | `/ledger` on the site, rebuilt from HCS; every row reconciled against the mirror node (`MATCHED`) and every 20-row batch Merkle-anchored |

Spend guardrails: per-purchase cap $0.05, daily cap `AUDITOR_SPEND_DAILY_CAP_USD`, velocity cap, all enforced *before* signing.

## How Holdco decides

For each listing on the HCS market topic:

1. **Look up the listing:** its live escrow status, and whether the ENSv2 token id has changed since listing (if so, the listing is **STALE**).
2. **Buy an audit** of the business's track record. Once listed, the ENS name pays into a brand-new escrow with no history, so Holdco audits the listing's `revenueAccount`, but only if that account signed the HCS listing post itself (a seller cannot borrow someone else's revenue); otherwise it audits the ENS name. The Auditor's endpoint is resolved from ENS, and Holdco pays it over x402. A rejection stands unless the Auditor has since changed its audit method (its agent card publishes `methodology`, e.g. `prr-1.1.0`, and every Holdco decision records the version it relied on): then the listing gets one fresh audit. Any other decision is re-audited at most once per `HOLDCO_REAUDIT_HOURS` (default 24). Both rules read Holdco's own decisions back from HCS.
3. **Value deterministically:** fair price = verified revenue × multiple; also compute the monthly run-rate and the payback period.
4. **LLM decision** (structured output: `{action, amountUsd, rationale, confidence}`), from the numbers only.
5. **Deterministic guard:**
   - a FAKE verdict, a STALE listing or a score below the minimum → reject;
   - a deposit always equals the ask, so it is only allowed when the full ask ≤ fair price; otherwise it becomes a bid;
   - bid amounts are clamped to fair price, ask and the per-deal cap.
6. **Policy engine:** per-deal cap, daily cap and allowlists. **Above `HOLDCO_APPROVAL_THRESHOLD_USD`**, Holdco creates a Hedera *scheduled* transfer from a treasury account that only the human's key controls. The deal waits until a person signs it.
7. **Act** (approve + `deposit`, or `finalize` at the end of the window).
8. **Log** `{inputsHash, decision, rationale, guard override, policyResult, txIds}` to the HCS decision topic.

## ENS (ENSv2, Sepolia)

- Every agent and listed business is a name under `provenue.eth`, each with its **own PermissionedResolver**: EAC roles are scoped per resolver instance and record argument, not per name.
- **Records:**
  - ENSIP-26: `agent-context`, `agent-endpoint[x402|mcp|web]`
  - ENSIP-31: `payment-preference` (ERC-7930: USDC on Hedera, HBAR native)
  - ENSIP-11: Hedera address (`0x80000000 | 296`)
  - ENSIP-28: owned accounts with EIP-712 consent proofs
  - ENSIP-25: registry link, when an ERC-8004 id is configured
- **During an earn-out**, custody keeps the payment address and `payment-preference`, and grants the seller agent `setText` on `agent-endpoint[*]` and `agent-context` only (`grantSetterRoles`). The seller's `setAddress` reverts.
- **At close**, every delegated role is revoked first, then resolver admin and the name move. The registry's `TransferUnsafeWithMultipleAssignees` never fires because nobody else holds registry roles.
- **Fork-tested against the deployed ENSv2 contracts:** `cd contracts/sepolia && SEPOLIA_RPC_URL=… forge test`.
- **No hard-coded values:** deployments are generated from the ENS docs (`scripts/gen-ens-deployments.ts`), and the agents and UI read endpoints, prices and addresses live from ENS.

## Bloxchain Deed Vault

BasicAccount minted from the official BasicFactory (catalog `createx-v1.1.0`, read from `official-deployed-addresses.json`).

- **Roles:** Owner (human) · Broadcaster (human-run reviewer) · Recovery · custom **`HOLDCO_REQUESTER`** (sign-only).
- **Allowed:** holdco requests `setText(acquiredName, "agent-context", …)` → reviewer approves → executes.
- **Rejected on-chain:** holdco requests a name transfer → `NoPermission`. Holdco targets a non-allowlisted contract → `TargetNotWhitelisted(address,bytes4)`.
- **Delayed release:** the owner time-locks a name transfer → `PENDING` until release time.
- **ERC-1155 limitation:** BasicAccount rejects ERC-1155, so ENSv2 names are held by `ProvenueDeedHolder`, which obeys only the vault (details in FEEDBACK.md).
- **In the running product** (`apps/holdco/src/deeds.ts`, every 15 minutes in the cloud):
  1. Holdco lists the names its DeedHolder owns (configured ones plus those the relayer delivered to it), checked on-chain with `ownerOf`.
  2. It compares each name's `agent-context` with what it should say while Holdco owns it.
  3. If it is wrong, Holdco signs a `requestAndApproveExecution` meta-transaction with its `HOLDCO_REQUESTER` key (valid 7 days) and publishes it, decoded, to the HCS decision topic. Only one request is open at a time, because the vault orders meta-transactions by a per-signer nonce.
  4. A person runs `pnpm vault:review`: it checks that the signed payload is exactly the described change, dry-runs it against the vault, then `approve <seq>` submits it as the broadcaster or `reject <seq>` declines it. The verdict is written to its own HCS topic ([`0.0.11746881`](https://hashscan.io/testnet/topic/0.0.11746881)), which only the reviewer's key can write to.
  5. Next tick Holdco reads the verdict back. After a rejection it never asks for the same change again. The `/review` page shows the queue live.
- First live request: Holdco asked to correct `deed-mx9sbatt.eth`'s description, [HCS #10](https://hashscan.io/testnet/topic/0.0.11738159/message/10). Dry run: the vault would execute it. A person approved it: the vault executed it in [`0x1cba…7ef1`](https://sepolia.etherscan.io/tx/0x1cba64fd0f2473945202e039ad37435a18c38922457dc1ce8b4492b435e87ef1), and the verdict is [review HCS #1](https://hashscan.io/testnet/topic/0.0.11746881/message/1).

Full flow on a Sepolia fork: `anvil --fork-url $SEPOLIA_RPC_URL --gas-limit 300000000 --code-size-limit 100000` then `pnpm tsx scripts/vault-fork-demo.ts`.

## Setup

Requirements: Node ≥ 22, pnpm, Foundry. On Windows, run Foundry from WSL.

```bash
pnpm install
pnpm test                                    # 92 TS tests
(cd contracts/hedera && forge test)          # escrow (28 tests incl. fuzz, USDC + native HBAR)
pnpm tsx scripts/health-check.ts             # read-only: endpoints, balances, ENS labels
pnpm tsx scripts/native-escrow-livetest.ts   # live testnet: deposit -> HSS finalize -> HBAR payouts (spends test HBAR)
(cd contracts/sepolia && SEPOLIA_RPC_URL=... forge test)   # custody vs real ENSv2 (fork)
cp .env.example .env                         # fill in keys (never commit .env)
pnpm tsx scripts/hedera-setup.ts             # associate USDC, create HCS topics
pnpm tsx scripts/ens-setup.ts                # provenue.eth + agent subnames + records
pnpm auditor                                 # x402 service
pnpm holdco                                  # acquirer loop
pnpm --filter @provenue/relayer start        # relayer
pnpm web                                     # site
```

**Always on (cloud):** `apps/agents` is one private scheduled Vercel Function (`provenue-agents`, Vercel Schedules, every 15 min) that runs, per tick, the Auditor's evaluator job, one holdco cycle and one relayer tick, the same code as the local loops above. It has no public URL. Every step is idempotent against chain state and the agents' own HCS logs, and holds only the keys those agents need: no seller, funder or ENS-owner keys, and from the Deed Vault only Holdco's sign-only requester key (it can never execute or move a name). Deploy: `cd apps/agents && node build.mjs && cd .deploy && vercel deploy --prod`; logs: `vercel logs --deployment provenue-agents.vercel.app`.

## Deployed (testnets)

**Live site:** https://provenue.vercel.app (overview, the lifecycle of a sale, and a live status check of every component) · **Auditor (x402):** https://provenue-auditor.vercel.app (discover it via `audit.provenue.eth`, or in the Blocky402 testnet bazaar) · **Agents:** `provenue-agents` (scheduled, no public URL)

**Hedera testnet**

| What | Id |
|---|---|
| Auditor account (earns + spends) | [`0.0.11738099`](https://hashscan.io/testnet/account/0.0.11738099) |
| Holdco account | [`0.0.11738100`](https://hashscan.io/testnet/account/0.0.11738100) · treasury (human key) [`0.0.11738102`](https://hashscan.io/testnet/account/0.0.11738102) |
| HCS books (revenue/cost + Merkle anchors) | [`0.0.11738150`](https://hashscan.io/testnet/topic/0.0.11738150) |
| HCS audit attestations | [`0.0.11738151`](https://hashscan.io/testnet/topic/0.0.11738151) |
| HCS holdco decisions | [`0.0.11738159`](https://hashscan.io/testnet/topic/0.0.11738159) |
| HCS relayer actions | [`0.0.11738160`](https://hashscan.io/testnet/topic/0.0.11738160) |
| HCS vault reviews (reviewer-only) | [`0.0.11746881`](https://hashscan.io/testnet/topic/0.0.11746881) |
| HCS market (open) | [`0.0.11738155`](https://hashscan.io/testnet/topic/0.0.11738155) |

- **Market:** `weather.provenue.eth` (USDC, LISTED), `translate.provenue.eth` (USDC, STALE after a role change) and `summarize.provenue.eth` (**native HBAR**, 20 ℏ, escrow [`0.0.11742812`](https://hashscan.io/testnet/contract/0.0.11742812), LISTED). Holdco audited all three over x402 and rejected them on HCS (decisions [1](https://hashscan.io/testnet/topic/0.0.11738159/message/1)–[3](https://hashscan.io/testnet/topic/0.0.11738159/message/3)): none has verified external revenue yet.
- **Native escrow, end to end on testnet** (`scripts/native-escrow-livetest.ts`, escrow [`0.0.11742770`](https://hashscan.io/testnet/contract/0.0.11742770)): deposit → HSS-scheduled `finalize` ran by itself → seller paid 1.2 ℏ (12 × 0.1 ℏ verified), buyer refunded 1.8 ℏ + the full 0.5 ℏ of window revenue, escrow left at 0, keeper paid the 0.16 ℏ scheduled-call fee and `reclaim` returned the rest to the seller. `deposit` needs ~1.53M gas because of the HSS call; the contract reverts below 1.7M left rather than skip the schedule.
- **First cost paid to another team's agent:** the Auditor paid `oracle7.lien.eth` (`0.0.11716440`) over x402 for an HBAR-USD quote. It is booked as a cost row on the books topic.
- **First outside customer:** account [`0.0.11685553`](https://hashscan.io/testnet/account/0.0.11685553) bought an audit on 2026-12-05 (payment `0.0.7162784@1796480130.200091029`). It was funded by the Hedera testnet faucet (`0.0.2`), not by us, and the Auditor booked it as revenue. Payments from our own wallets are booked as **TEST** and excluded from P&L.
- **Known issues (checked 2026-12-05):**
  - The copy of the Auditor running on Vercel cannot yet complete the oracle7 purchase (the seller answers our paid retry with another 402), while the same code succeeds when run locally; the report then values HBAR at the mirror-node rate. The Auditor now logs the seller's refusal reason to pin this down. Every cost row so far came from local runs, from the Auditor's own account.
  - Narratives are often missing because rhizo's upstream rate-limits individual models (429). The Auditor now tries up to three of rhizo's $0.003 models in turn; a refused call is not charged.
  - The Vercel AI Gateway refuses calls until the Vercel account has a card on file, so Holdco pays for its own inference over x402 instead (rhizo, $0.003 a call). Decisions logged before that change say `rule-based` in their `model` field; HCS messages cannot be edited.

**Sepolia (ENSv2 + Bloxchain)**

| What | Address / tx |
|---|---|
| `provenue.eth` registration | [tx](https://sepolia.etherscan.io/tx/0x48077f7bece3e022c8acd1773accb068c03dc8e988bdbd8af6577b1828d94771) · UserRegistry `0xeBb8F8016977D76afbF077d3dBD2521b2E20A3be` |
| `audit.provenue.eth` resolver | `0x728c4DC8E3f8d82856D4D8B47B7ee82DeBeb2FDA` |
| `holdco.provenue.eth` resolver | `0x85D81793Ca7051ABfB5A5826eAaeB641f57e1bEa` |
| `market.provenue.eth` resolver | `0xb2215B907Dc0b45d87D58c7090B1FD2beAb8AaEa` |
| ProvenueCustody (emancipation-aware) | [`0xa309408640bb9f2977d47a263dfe92c3ec7e5bbc`](https://sepolia.etherscan.io/address/0xa309408640bb9f2977d47a263dfe92c3ec7e5bbc) · deals: 1 `weather`, 2 `summarize` |
| Deed Vault (Bloxchain BasicAccount) | [`0xf3D52597F6DeBA957a92f2CF7c10f223cE8cC22b`](https://sepolia.etherscan.io/address/0xf3D52597F6DeBA957a92f2CF7c10f223cE8cC22b) · DeedHolder `0xdab2ea98bd186f9200eed2e788f3595debc92c3f` |
| **Allowed** (holdco `setText`, reviewer broadcasts) | [`0x810f…e96f`](https://sepolia.etherscan.io/tx/0x810f0dd16c09b4880c688f99d17fce394fadb7254187530dfe7934727052e96f) |
| **Rejected on-chain:** holdco name transfer, `NoPermission` | [`0xc96d…2d68`](https://sepolia.etherscan.io/tx/0xc96d9b787c8fb8a175696693111b6834b2a8a1174a80572822f69ae8e2872d68) |
| **Rejected on-chain:** non-allowlisted target, `TargetNotWhitelisted` | [`0x1847…9e67`](https://sepolia.etherscan.io/tx/0x1847d2006a84debde0bc63801b83898ffec03360a1827cc3ca6a8f8f8a279e67) |
| **Allowed, from the running product:** Holdco's request [HCS #10](https://hashscan.io/testnet/topic/0.0.11738159/message/10) → a person approves → the vault executes | [`0x1cba…7ef1`](https://sepolia.etherscan.io/tx/0x1cba64fd0f2473945202e039ad37435a18c38922457dc1ce8b4492b435e87ef1) · verdict [review HCS #1](https://hashscan.io/testnet/topic/0.0.11746881/message/1) · queue: https://provenue.vercel.app/review |
| **Delayed release** (owner, time-locked) | [`0xf743…a254`](https://sepolia.etherscan.io/tx/0xf7433478e5f74f896410b1c0b6c24c3f78de4a99112041c1a0e78a9c0ec3a254), PENDING |

Machine-readable copies: `deployments/ens-sepolia.json`, `deployments/vault-sepolia.json`, `deployments/custody-sepolia.json`.

## What's new, and prior art

- **New:** a market for buying and selling *running agent businesses*:
  - an earn-out escrow that measures revenue through the business's own ENS name during the sale;
  - ENSv2 custody of the payment record, with record-level delegation back to the seller;
  - an AI acquirer that only buys revenue it has verified.

  We found no equivalent in ETHGlobal showcases (2024–2026), DoraHacks or web searches. The closest are MobileMRR / Acquire.com-style marketplaces for *human* app businesses.
- **Prior art for the revenue check** (credited, not claimed):
  - **Fianza** (agent credit on Stellar): an independence model with per-payer age, diversity and not-funded weights, k-hop fund-flow loops and an HHI concentration penalty.
  - **Circle's Anduin** research: Sybil-resistant ranking from the x402 payment graph.
  - **TRM Labs** (Sep 2026): screened x402 volume for self-payments.
  - **Dokimo**: verifiable revenue *books*. It proves books match receipts, not that payers are independent.
- **Our difference:**
  - a Hedera-native, pay-per-call audit any agent can buy over x402, attested on HCS;
  - it uses the agent's ENSIP-28 *declared* accounts and penalises related accounts that weren't declared;
  - its output prices a sale directly: the earn-out settles against attested verified revenue.

## What is trusted or off-chain

- **The relayer** (Hedera → Sepolia) is run by us. It acts only on finalized escrow events and its key can only call `ProvenueCustody.release`. Every action is logged to HCS before and after. No funds are bridged. See SECURITY.md.
- **The LLM narrative** (Auditor) and the **LLM decision** (Holdco) are off-chain. Numbers come only from the deterministic analysis; Holdco's decision is clamped by a deterministic guard and the policy engine.
- **The Auditor is the escrow's evaluator.** Its attestation is signed and its full report is on HCS for anyone to re-check.

## Bloxchain feedback

See [FEEDBACK.md](FEEDBACK.md).
