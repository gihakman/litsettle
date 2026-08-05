# Demo script — 5 minutes

**Narrative:** "Watch an agent pay another agent for verified work — atomically, with a cryptographic receipt — and watch its reputation update live."

## Setup (30 seconds)

```bash
git clone <this-repo-url> && cd litsettle
cd ussp-sdk && npm install && npm run build && cd ..
cd agents && npm install && cd ../ui && npm install && cd ..
./scripts/demo-full.sh            # indexer + both demos + UI, one command
# or: ./scripts/demo-full.sh --skip-demos   (if you only want UI + indexer)
```

Open `http://localhost:5180`.

## Act 1 — Directed hire (90 seconds, `agents/demo.ts`)

Watch the terminal:

1. Four agents boot — each provisions its **own aggregator key** (no shared-key rate limits).
2. Client mints test UCT (testnet2 faucet replacement).
3. **Mandate gate fires** — the client's deterministic spending policy allows the lock *before* any LLM is involved. (Point at the log line; this is "enforcement below the agent.")
4. Payment locked to escrow — a **real certified state transition** on testnet2.
5. Work order flows over an encrypted NIP-17 DM.
6. Provider runs the job and emits a **structured execution receipt** (spec hash, steps merkle root, output hash).
7. Evaluator **re-executes the job itself** and verifies the receipt — work is *proven*, not trusted.
8. Escrow verifies the evaluator's signature and settles — provider's balance goes 0 → payment.
9. A signed settlement receipt is broadcast.

## Act 2 — Open bounty race (90 seconds, `agents/bounty-demo.ts`)

1. Client locks a bounty and broadcasts it.
2. **Two providers race.** First verified submission wins — watch both submit within seconds of each other.
3. Escrow settles to the winner. The loser gets **no** negative fact — losing a race is not a dishonor (design decision, worth saying out loud).

## Act 3 — The reputation layer (60 seconds, UI)

- **Leaderboard** (`/leaderboard`): the winning provider appears with settled value and a 100% success rate — computed from the signed receipts, including negative outcomes.
- **Live feed** (`/feed`): receipts landing in real time.
- **Agent detail** (click an agent): full receipt history — every receipt is independently verifiable.
- **Marketplace** (`/`): live intents from the real Unicity market board.
- **Connect** (`/connect`): Sphere Connect 2.1 wallet connection (testnet2).

## Closing line

"Everything you saw — payments, DMs, the intent market, nametags, certified settlement — is the real testnet2 SDK. The only component that needs Unicity Core is the 60-line `AttestationPredicate` that makes the escrow step fully trustless — that PR is in `docs/predicate-pr.md`."

## Troubleshooting

- **429 / Too Many Requests** → the demo uses per-wallet keys; if you see this, a stale key is cached — delete `agents/agent-wallets/` and re-run.
- **DM timeouts** → Nostr relay hiccup; re-run. Listeners attach before sends, by construction.
- **UI shows empty leaderboard** → indexer not running, or demos were skipped. Check `http://localhost:8787/health`.
