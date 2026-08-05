// Nostr identity + NIP-17 DM transport for the browser.
//
// The user's Nostr key is DERIVED from a one-time EVM wallet signature —
// the same wallet always derives the same key, there is nothing to back up,
// and no extra key ever touches disk. This replaces the hosted-wallet
// mailbox the Sphere version used.
import { getPublicKey, nip17, SimplePool } from 'nostr-tools';

/** Fixed, human-readable message the wallet signs once per session.
 *  Not a transaction — costs nothing, moves nothing. */
export const NOSTR_DERIVATION_MESSAGE =
  'LitSettle: derive your Nostr messaging identity (v1).\n' +
  'This signature is free, is not a transaction, and only lets this dApp ' +
  'send encrypted work-order DMs on your behalf.';

/** Relays the rail speaks on. Keep this list in sync with the daemons. */
export const NOSTR_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.nostr.band'];

export interface NostrIdentity {
  privkey: Uint8Array;
  pubkey: string; // 32-byte x-only hex
}

/** signMessage: wagmi's signMessageAsync — prompts the wallet once. */
export async function deriveNostrIdentity(
  signMessage: (message: string) => Promise<string>,
): Promise<NostrIdentity> {
  const signature = await signMessage(NOSTR_DERIVATION_MESSAGE);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  const privkey = new Uint8Array(digest);
  return { privkey, pubkey: getPublicKey(privkey) };
}

/** Gift-wrap (NIP-17) a protocol message to a recipient and publish it.
 *  Resolves as soon as ONE relay accepts the event. */
export async function sendEncryptedDm(
  identity: NostrIdentity,
  recipientPubkey: string,
  message: string,
): Promise<void> {
  const wrap = nip17.wrapEvent(identity.privkey, { publicKey: recipientPubkey }, message);
  const pool = new SimplePool();
  try {
    await Promise.any(pool.publish(NOSTR_RELAYS, wrap));
  } finally {
    pool.close(NOSTR_RELAYS);
  }
}

/** Fetch gift-wrapped DMs addressed to `identity` (newest first). Used to
 *  pick up provider job-output receipts. */
export async function fetchDmReplies(identity: NostrIdentity, limit = 100): Promise<Array<{ content: string; createdAt: number }>> {
  const pool = new SimplePool();
  try {
    const events = await pool.querySync(NOSTR_RELAYS, { kinds: [1059], '#p': [identity.pubkey], limit });
    const out: Array<{ content: string; createdAt: number }> = [];
    for (const ev of events) {
      try {
        const rumor = nip17.unwrapEvent(ev, identity.privkey);
        out.push({ content: rumor.content, createdAt: rumor.created_at });
      } catch { /* not for us / undecryptable */ }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  } finally {
    pool.close(NOSTR_RELAYS);
  }
}
