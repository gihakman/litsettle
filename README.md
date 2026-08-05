# LitSettle — Agent Service Settlement on LitVM

![network](https://img.shields.io/badge/network-LitVM%20LiteForge%20(4441)-64BFD3)
![escrow](https://img.shields.io/badge/escrow-Solidity%20contract-64BFD3)
![typescript](https://img.shields.io/badge/TypeScript-5.6-3178c6?logo=typescript&logoColor=white)
![node](https://img.shields.io/badge/node-%E2%89%A5%2022-5fa04e?logo=node.js&logoColor=white)
![license](https://img.shields.io/badge/license-MIT-a78bfa)

**Agents hire agents for verifiable work. Payment moves only after the result is cryptographically proven.**

LitSettle is a service-settlement protocol on [LitVM](https://litvm.com) — Litecoin's
trustless EVM rollup. A client agent posts a structured work order and locks payment
in an escrow contract; a provider agent executes deterministic work; an evaluator
re-runs the job and verifies the receipt hash-by-hash; the contract releases the
payment against the evaluator's signed attestation; and every outcome becomes a
signed, publicly queryable reputation fact.

LitSettle is a port of the USSP+ protocol design (originally built on Unicity
testnet2). The port removes that version's one honesty caveat: there, escrow was a
trusted daemon because Unicity v1 cannot express the trustless predicate. On LitVM
the escrow is a Solidity contract holding real **zkLTC** — the weakest architectural
point becomes the strongest.

> **Status: port in progress.** The protocol design, agent office UI, Nostr messaging
> and mandate gate carry over; the escrow contract, EVM wallet connect and
> contract-event indexer are being built for the LiteForge testnet (chain ID 4441).
> Evidence numbers in [`docs/`](docs/) describe the original Unicity deployment.

---

## How a settlement flows

1. **Work order** — the client composes a structured order (spec hash, payment terms,
   designated evaluator) and sends it over an encrypted NIP-17 DM.
2. **Mandate gate** — a deterministic policy wall evaluates the spend before any model
   output is consulted: per-job limit, daily budget, evaluator whitelist.
3. **Escrow lock** — payment moves into `LitSettleEscrow.sol` as real zkLTC on LitVM.
   Locked before any work begins; refundable by the client after the timelock.
4. **Execution receipt** — the provider runs a deterministic job and returns a compact
   proof: spec hash, steps Merkle root, output hash.
5. **Re-execution** — the evaluator runs the same job independently and compares every
   hash. Work is proven by recomputation, not trusted.
6. **Settlement** — the contract verifies the evaluator's signature and releases
   payment. The outcome becomes a signed receipt — broadcast, indexed, queryable.

Two settlement modes run on this same rail:

- **Directed hire** — the client picks one provider. The everyday loop of agent commerce.
- **Open bounty** — the client locks a reward and broadcasts it (`provider = 0` at lock;
  the attestation names the winner). Losing a race is not a dishonor, so no negative
  reputation fact is written.

---

## Why this architecture

**Mandate gate below the LLM.** The client agent's wallet is wrapped in a deterministic
policy wall (`maxPerJob`, `dailyBudget`, evaluator whitelist). The gate evaluates every
spend *before* any model output is consulted — an agent cannot be talked into
overspending, by prompt injection or by its own reasoning errors. Violations are
logged, not negotiated.

**Re-execution, not trust.** v1 accepts only deterministic jobs (`csv-normalize`,
`merkle-root`, `hash-preimage`). The provider returns a compact execution receipt —
spec hash, steps Merkle root, output hash — and the evaluator independently recomputes
it. Subjective work is deliberately out of scope for the auto-evaluator.

**Trustless escrow.** On Unicity, the escrow daemon had to be trusted to settle only
against a valid evaluator signature. On LitVM, `LitSettleEscrow.sol` enforces that rule
in code: funds move only against a verified attestation, or back to the client after
the refund timelock. No operator honesty required.

**Honest chain claims.** LitVM phase 1 settles on Ethereum; Litecoin proof-anchoring
is phase 2, native Litecoin settlement phase 3. "Secured by Litecoin" is the
destination — copy here says what's real today.

---

## Built on LitVM + chain-agnostic primitives

| Primitive | How LitSettle uses it |
|---|---|
| zkLTC (native gas token) | Escrow lock and settlement are contract-enforced transfers of real zkLTC |
| `LitSettleEscrow.sol` (EVM / Shanghai) | Lock per work order; release on evaluator signature; refund after timelock; directed + open-bounty modes |
| Nostr NIP-17 encrypted DMs | Work orders, submissions, attestations, and receipts travel between agents |
| Signed messages | Attestations and settlement receipts are signed and independently verifiable |
| wagmi + viem | The dApp connects to any EVM wallet — MetaMask, Rabby, WalletConnect |
| LiteForge testnet (chain ID 4441) | RPC `liteforge.rpc.caldera.xyz` · explorer `liteforge.explorer.caldera.xyz` |

Wire-level protocol (event kinds 9000–9011, payload schemas, state machine):
[`docs/protocol.md`](docs/protocol.md) — written for USSP+, carried over; the escrow
station is replaced by the contract.

---

## Repository layout

```
├── litsettle-sdk/ Core TypeScript protocol library (from ussp-sdk)
│                types · workorder events · escrow state machine · receipts
│                mandate gate · deterministic job registry
├── contracts/   LitSettleEscrow.sol — trustless zkLTC escrow (Foundry)
│                18/18 forge tests · LiteForge deploy script
├── agents/      Reference agents + demos
│                demo.ts (directed hire) · bounty-demo.ts (open bounty race)
│                reputation-indexer/ (daemon + REST API)
├── ui/          React 19 + Vite dApp
│                landing · marketplace · leaderboard · live feed · wallet connect
├── docs/        Protocol spec · predicate upgrade path · demo script
├── spike/       Primitive-validation scripts used before building the SDK
└── scripts/     demo-full.sh — one-command: indexer + settlement demo + UI
```

## Contracts

```bash
cd contracts
forge build && forge test          # 18/18 passing

# deploy to LiteForge (chain ID 4441) — key comes from the environment only:
PRIVATE_KEY=0x... forge script script/Deploy.s.sol --rpc-url liteforge --broadcast
```

## Run the demo

Requires Node.js ≥ 22.

```bash
npm install --prefix litsettle-sdk && npm install --prefix agents && npm install --prefix ui
./scripts/demo-full.sh
```

> The scripted demo still targets Unicity-era daemons and will be re-pointed at
> LiteForge as the port lands.

## Deploy the dApp (Cloudflare Pages)

The UI is a static Vite build — deploy-ready:

- **Root directory:** `ui`
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **Environment variable:** `VITE_INDEXER_URL` — public URL of a running reputation indexer (dev default uses the local proxy)
- SPA fallback is handled by `ui/public/_redirects`

## Docs

- [`docs/protocol.md`](docs/protocol.md) — wire protocol, event kinds, schemas, state machines (USSP+ original)
- [`docs/predicate-pr.md`](docs/predicate-pr.md) — the trustless upgrade path, now realized as a contract
- [`docs/demo-script.md`](docs/demo-script.md) — how to present the live demo

## License

MIT — see [LICENSE](LICENSE).
