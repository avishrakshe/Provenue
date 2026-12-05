# Security, trust model and limits

## Key custody

| Key | Held by | Can do |
|---|---|---|
| Auditor Hedera key (ECDSA) | auditor server env | receive x402 revenue, pay ≤ $0.05 per purchase and the daily cap (policy-checked), publish to the books and attestation topics, attest as the escrow evaluator |
| Holdco Hedera key | holdco env | buy audits (audit budget), deposit ≤ per-deal cap, finalize escrows, publish decisions. **Cannot** move treasury funds: above the approval threshold it can only *schedule* a transfer that needs the human treasury key |
| Holdco treasury key | a human | signs scheduled funding transfers |
| `HOLDCO_REQUESTER` key (Sepolia) | holdco env | sign meta-tx *requests* only, for allowlisted `setText` / swap / approve. No execute, no name transfers |
| Vault Owner / Broadcaster / Recovery | humans (the broadcaster is a reviewer service a human operates) | configure / execute approved requests / recover. **Agents never see these keys** |
| Relayer key (Sepolia) | relayer env | `ProvenueCustody.release` only (custody checks `msg.sender == relayer`) |
| ENS owner key | a human | the `provenue.eth` root and agent records |

Keys live in `.env` or a secret store only. `.env` is git-ignored. Signed Bloxchain requests (`.bloxmeta.json`) are bearer instruments: they are never put in URLs or on the public site.

## Trust model

- **Relayer (Hedera → Sepolia).** Run by us.
  - It reads `Settled` / `Refunded` events from the Hedera mirror node and calls `release` on the custody contract.
  - It publishes `release.intent` and `release.done` to an HCS topic, so its behaviour is publicly auditable.
  - It cannot move funds: no funds are bridged, and Hedera settlement is final before the relayer acts.
  - What it *could* do wrong: release a name to the wrong side, or not release at all. It cannot take the name for itself, because release goes to the escrow's buyer or seller per the listing. A compromise is detectable from the HCS log.
- **Evaluator.** The Auditor attests verified revenue to the escrow.
  - Its full report and signature are on HCS, and the analysis is deterministic and re-runnable from the stored data.
  - If it never attests, the escrow refunds the buyer after the grace period, and anyone can call `finalize`.
- **LLMs.** They produce narrative and proposals only. Numbers are deterministic; Holdco's actions pass a deterministic guard and the policy engine before signing.
- **Facilitator (Blocky402).** It settles x402 payments and pays their fees. We verify settled transactions on the mirror node (reconciliation `MATCHED`).

## Known limits

- **Inbound transfers count as payments.** An owner top-up from an old, busy wallet can look like revenue; it is only caught when the wallet is related, declared, or a fresh funder. Planned: tag transfers whose fee payer is an x402 facilitator as x402 revenue.
- **Hub threshold.** The presumed-owner rule ignores accounts with ≥ 20 counterparties (exchanges, faucets). A sophisticated seller who funds sybils through an exchange withdrawal is not caught by ancestry; concentration, cadence and freshness still apply.
- **Partial funding graph.** The mirror node exposes the first page of each account's history; quick audits cap at 120 accounts.
- **Contract status.** Contracts are unaudited hackathon code, and Bloxchain is in beta. Testnets only.

## Reporting

Please open a private security advisory on the GitHub repository.
