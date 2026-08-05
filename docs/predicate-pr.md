# AttestationPredicate — the trustless upgrade path (proposal for Unicity Core)

**Status:** proposal, not shipped. USSP+ v1 settles through a provable-behavior escrow agent. This document is the honest, minimal protocol change that removes that trust point entirely.

## The change

One new predicate type in `@unicitylabs/state-transition-sdk`, alongside the existing `SignaturePredicate` and `BurnPredicate`:

```ts
/**
 * AttestationPredicate(evaluatorPubkey, workHash)
 * Spending condition: the unlock script must carry a valid secp256k1 signature by
 * `evaluatorPubkey` over SHA-256(canonical({ workHash, submissionHash })).
 * Evaluation is local and deterministic — a plain signature check.
 */
export class AttestationPredicate implements IPredicate {
  constructor(
    public readonly evaluatorPubkey: Uint8Array, // 33-byte compressed secp256k1
    public readonly workHash: Uint8Array,        // 32 bytes
  ) {}

  verify(unlock: IUnlockScript, ctx: VerificationContext): boolean {
    const sig = unlock.bytes; // 65-byte [R‖S‖V]
    const msg = sha256(canonicalize({ workHash: this.workHash, submissionHash: ctx.aux.submissionHash }));
    return ecdsaVerify(sig, msg, this.evaluatorPubkey);
  }

  encode(): EncodedPredicate { /* CBOR: [ATTESTATION_TYPE, evaluatorPubkey, workHash] */ }
  static decode(bytes: Uint8Array): AttestationPredicate { /* … */ }
}
```

~60 lines. No new cryptography (one signature check). No consensus change, no aggregator change, no BFT change — predicates are evaluated locally by the relying party in the bearer-token model.

## How USSP+ uses it

Today: `client → escrow agent → provider` (escrow holds funds, emits signed receipts).

With the predicate: the client mints the payment token with a **composed genesis predicate**:

```
Or(
  SignaturePredicate(clientPubkey),                       // refund branch after timelock
  And(
    AttestationPredicate(evaluatorPubkey, workHash),      // work verified
    SignaturePredicate(providerPubkey)                    // only the provider may claim
  )
)
```

The token is locked *by the predicate itself*, not by an agent. The provider claims it by presenting the evaluator's attestation in the unlock script. The escrow agent's role collapses to optional receipt-broadcasting. The timelock refund uses the standard refund branch pattern from the predicates paper.

## Why the core team should take it

- It is the smallest possible change that turns "agent pays agent for verified work" from an app-level convention into a **protocol-guaranteed** operation.
- It generalizes: any conditional-release flow (bounties, milestone payments, service escrows) is a Boolean composition over the same primitives.
- USSP+ is the reference implementation: the entire client/provider/evaluator/receipt stack already runs on testnet2 today; the predicate is a drop-in replacement for the escrow's custody, not a redesign.

## What we deliberately did NOT do

We did not fake this predicate client-side, did not simulate validator enforcement, and did not claim trustlessness we don't have. v1's escrow is honest about its trust model — that candor is exactly why this PR is small.
