# Provenue

**The market for AI agent businesses. Pay for revenue that's real.**

Agents now earn money over x402, and an agent that earns is a *business*: it can be valued, bought, sold or shut down. Two things are missing:

1. **Nobody can tell real agent revenue from fake revenue.** Funding a few wallets and paying your own agent is trivial.
2. **There is no safe way to buy a running agent.** Customers find an agent by its name, so whoever controls the name controls the revenue.

Provenue is three agents and two contracts that fix both.

| Piece | Where | What it does |
|---|---|---|
| `audit.provenue.eth`, the **Auditor** | Hedera testnet | Sells *Proof-of-Real-Revenue* audits over x402 (Blocky402). Traces where every payer got its money, flags self-funded / related / round-trip / bot payers, returns verified external revenue + score, attests the signed report on HCS. Pays other agents over x402 for its own inference and price data. Keeps its books on HCS. |
| **`ProvenueEarnout`** escrow | Hedera (Solidity + HTS + HSS) | One escrow per listing. During the earn-out the business's ENS payment address points here, so customers keep paying the same name. A HIP-1215 scheduled call finalizes: `price = min(ask, multiple × verified revenue)`, refund to the buyer. |
| `holdco.provenue.eth`, the **Acquirer** | Hedera testnet | An LLM agent (Hedera Agent Kit plugin `provenue`) that buys audits, values businesses from *verified* revenue, deposits, and settles. Guardrails: policy engine + human approval above a threshold. Every decision → HCS. |
| **`ProvenueCustody`** + ENSv2 | Sepolia | Holds the name during the sale with its own PermissionedResolver. Payment routing stays with custody; the seller agent keeps only its operational records (Enhanced Access Control record delegation). |
| **Deed Vault** | Sepolia, Bloxchain | Holdco's acquired names + treasury. Holdco can only *request*; a human approves; the contract enforces. Transfers only via time-locked Delayed release. |

Design inspiration: [Tabula](https://github.com/avishrakshe/Tabula) (policy engine, per-agent books, Merkle-anchored ledger, reconciliation, dashboard). **All code in this repository was written for this project**; nothing is copied or imported from Tabula.

---

## Architecture

```
 other teams' agents ──x402 (Blocky402, USDC/HBAR)──▶ audit.provenue.eth (Hono)
                                                     │  mirror-node funding graph → packages/analysis
                                                     │  pays rhizo (inference) + usevouch (price) via x402
                                                     ├─ HCS books topic: revenue/cost rows + Merkle roots
                                                     └─ HCS attestation topic: signed report (hash + body)
 holdco.provenue.eth ── buy_audit (x402) ─▶ Auditor     ProvenueEarnout (per listing, Hedera EVM)
   Agent Kit plugin "provenue"            deposit ─────▶  ▲ customers pay the ENS name → land here
   LLM decision → guard → policy          finalize (HSS scheduled call)  │ Auditor attests verified revenue
   HCS decision log; >threshold → scheduled transfer needs human key     │
                                                                          ▼ Settled / Refunded
 relayer (we run it; logs every action to HCS) ──────────────▶ Sepolia: ProvenueCustody.release
 Sepolia: ENSv2 provenue.eth subtree · one PermissionedResolver per listed business
          Bloxchain BasicAccount (Deed Vault) + ProvenueDeedHolder · Uniswap Trading API (governed)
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
packages/vault     Bloxchain Deed Vault + Uniswap Trading API client
contracts/hedera   ProvenueEarnout.sol (Foundry, 14 tests incl. fuzz)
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
| Marginal cost | ≈ $0.003 inference (rhizo) + $0.005 HBAR price (usevouch), both paid **to other teams' agents** over x402, + HCS fees (~$0.0001/chunk) |
| Break-even | ≈ 1 quick audit covers ~10 audits' marginal costs; fixed cost is hosting |
| Live P&L | `/ledger` on the site, rebuilt from HCS; every row reconciled against the mirror node (`MATCHED`) and every 20-row batch Merkle-anchored |

Spend guardrails: per-purchase cap $0.05, daily cap `AUDITOR_SPEND_DAILY_CAP_USD`, velocity cap, all enforced *before* signing.

## How Holdco decides

For each listing on the HCS market topic:

1. **Look up the listing:** its live escrow status, and whether the ENSv2 token id has changed since listing (if so, the listing is **STALE**).
2. **Buy an audit** of the business's ENS name. The Auditor's endpoint is resolved from ENS, and Holdco pays it over x402.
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
- **Uniswap:** Trading API `/check_approval` → `/quote` → `/swap` with an explicit `x-universal-router-version`. The calldata becomes a governed request; only the allowlisted Universal Router target executes.

Full flow on a Sepolia fork: `anvil --fork-url $SEPOLIA_RPC_URL --gas-limit 300000000 --code-size-limit 100000` then `pnpm tsx scripts/vault-fork-demo.ts`.

## Setup

Requirements: Node ≥ 22, pnpm, Foundry. On Windows, run Foundry from WSL.

```bash
pnpm install
pnpm test                                    # 56 TS tests
(cd contracts/hedera && forge test)          # escrow
(cd contracts/sepolia && SEPOLIA_RPC_URL=... forge test)   # custody vs real ENSv2 (fork)
cp .env.example .env                         # fill in keys (never commit .env)
pnpm tsx scripts/hedera-setup.ts             # associate USDC, create HCS topics
pnpm tsx scripts/ens-setup.ts                # provenue.eth + agent subnames + records
pnpm auditor                                 # x402 service
pnpm holdco                                  # acquirer loop
pnpm --filter @provenue/relayer start        # relayer
pnpm web                                     # site
```

## Deployed

Addresses and explorer links are written to `deployments/` by the setup scripts. Every on-chain claim on the site links to HashScan or Sepolia Etherscan.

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

See [FEEDBACK.md](FEEDBACK.md). Bloxchain Builder Feedback Form: TODO at submission.
