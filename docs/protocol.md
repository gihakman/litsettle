# USSP+ Protocol Specification (v0.1, as implemented)

Service settlement for the Unicity agent economy: a client locks payment for verifiable work, a provider delivers a structured execution receipt, an evaluator attests by deterministic re-execution, escrow settles, and every outcome becomes a signed, broadcast receipt feeding public reputation.

This document describes the protocol **exactly as implemented** in `ussp-sdk/` and `agents/` — no aspirational features. For the trustless upgrade path see `predicate-pr.md`.

## 1. Roles

| Role | Description | Trust |
|---|---|---|
| Client | Pays for work. May be autonomous (mandate-gated) or a human via Sphere Connect. | Pays upfront into escrow; protected by refund path |
| Provider | Executes work and submits an execution receipt | Only paid after evaluator attestation |
| Evaluator | Deterministically re-executes the job and signs an attestation | Trusted for judgment; its signature is checked by escrow |
| Escrow | Holds locked funds; settles on valid attestation, refunds on timelock | Cannot claim funds for itself — every action emits a signed receipt; misbehavior is provable and reputation-fatal |
| Indexer | Consumes receipts, verifies escrow signature, computes public reputation | Anyone can run one; receipts are self-verifying |

## 2. Modes

- **Directed hire** — client picks one provider (`mode: 'directed'`).
- **Open bounty** — client locks a reward; the first provider whose submission verifies wins (`mode: 'bounty'`). Losers receive **no** negative reputation fact: losing a race is not a dishonor.

## 3. Message envelope

All protocol messages travel as NIP-17 encrypted DMs via `sphere.communications.sendDM`, each a JSON object:

```json
{ "kind": "ussp/<message_type>", "data": { ... } }
```

| `kind` | Direction | Payload |
|---|---|---|
| `ussp/service_request` | client → provider | full `ServiceRequest` |
| `ussp/bounty` | client → all providers | full `ServiceRequest` + job `input` |
| `ussp/acceptance` | provider → client | `{ requestId, providerPubkey, acceptedAt }` |
| `ussp/submission` | provider → evaluator | `ServiceSubmission` + job `input` |
| `ussp/attestation` | evaluator → escrow | `Attestation` + `signature` (signMessage over canonical JSON) |
| `ussp/lock_notice` | client → escrow | `{ requestId, amount, bounty? }` (heads-up before the on-chain lock) |
| `ussp/receipt` | escrow → client, provider, evaluator, indexer | final signed `SettlementReceipt` |

## 4. On-chain footprint (real testnet2 state transitions)

1. **Lock** — `client.payments.send(escrow, amount)` — certified by the aggregator.
2. **Settle** — `escrow.payments.send(provider, amount)` — certified.
   *(Refund path — `escrow.payments.send(client, amount)` after `refundTimelockUnix` — implemented in the state machine; exercised in timeout scenarios.)*

Everything else is off-chain: DMs, hashes, signatures.

## 5. Identifiers (all content-addressed, RFC 8785 canonical JSON + SHA-256)

- `requestId = canonicalHash(request-without-id)` (includes random 32-byte salt — anti-replay)
- `submissionHash = sha256(canonicalHash(submission-fields) ‖ auditHead)`
- `attestationId = canonicalHash(evaluatorPubkey ‖ submissionHash ‖ verdict ‖ attestedAt)`
- `receiptId = canonicalHash(unsigned-settlement-receipt)`

## 6. Structured execution receipt (the "verifiable work" core)

```json
{
  "specHash": "sha256 of canonical job spec",
  "stepsMerkleRoot": "merkle root over [params, input, output]",
  "outputHash": "canonicalHash(output)",
  "completedAt": 1785779310608
}
```

The evaluator **re-executes the job** (same deterministic code path via `JobRegistry`) and compares all three hashes. v1 job types (each with handler + verifier in `ussp-sdk/src/jobs.ts`):

1. `csv-normalize` — CSV → canonical JSON records
2. `merkle-root` — Merkle root of a string dataset
3. `hash-preimage` — nonce search under a difficulty target (hard to find, trivial to check)

Subjective work → `ai_jury` evaluation mode (roadmap, not in v1).

## 7. Escrow state machine

```
open → funded → accepted → submitted → attested_ok → settled
                          │      ↑________│  (attested_no → resubmit)
                          └→ cancelled | expired (timelocks)
```

Valid transitions are enforced by `EscrowStateMachine` (invalid transitions throw). Timelock helpers `isRefundable` / `isExpired` gate the recovery paths.

## 8. Mandate gate (client-side, deterministic)

Before any lock: `maxPerJob`, `dailyBudget` (rolling 24h), `allowedEvaluators`, `allowedJobTypes`, `allowedCounterparties`. Violations are recorded as signed `MandateViolation` facts — the enforcement-below-the-agent property: an LLM cannot talk its way past the gate.

## 9. Settlement receipt + reputation

On settle, escrow signs the canonical receipt and broadcasts it (`ussp/receipt`) to all parties and any configured indexers. Indexers re-verify the escrow signature, then record a fact:

```json
{ "provider": "@nametag", "outcome": "settled|dishonored|expired|refunded|contested",
  "amount": "1000000", "coinId": "UCT", "receiptId": "…", "settledAt": 0 }
```

Reputation = aggregate over all facts: settled count, success rate, value settled per coin, jobs by type, **and the negative outcomes** (dishonored/expired) that naive leaderboards hide.

## 10. Security notes (honest)

- Escrow is a **provable-behavior** trust point in v1: it holds funds briefly, but every release/refund decision is justified by a published, signed receipt. The trustless form (funds locked by a predicate, not by an agent) is `predicate-pr.md`.
- Attestation authenticity = evaluator's `signMessage` over canonical JSON, verified with `verifySignedMessage`.
- Replay: salt in every request; content-addressed IDs everywhere; receipts idempotent by `receiptId`.
- Rate-limit resilience: per-wallet SGW aggregator keys (`aggregator-key.ts`); on `CERTIFICATION_UNCONFIRMED` never re-send — `resumeOpenIntents()`.
