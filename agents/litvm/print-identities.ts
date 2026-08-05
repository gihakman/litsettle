// Prints the rail daemons' public identities (addresses + Nostr pubkeys) —
// the values the dApp needs in VITE_PROVIDER_*/VITE_EVALUATOR_*.
import { nostrKeyFromEvm } from './common.js';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';

const pkey = process.env.LITVM_PROVIDER_KEY as Hex | undefined;
const ekey = process.env.LITVM_EVALUATOR_KEY as Hex | undefined;
if (!pkey || !ekey) throw new Error('set LITVM_PROVIDER_KEY and LITVM_EVALUATOR_KEY first');

const p = nostrKeyFromEvm(pkey);
const e = nostrKeyFromEvm(ekey);

console.log('── provider ──');
console.log('VITE_PROVIDER_NAME=rail-provider');
console.log('VITE_PROVIDER_EVM=' + privateKeyToAccount(pkey).address);
console.log('VITE_PROVIDER_NOSTR=' + p.pubkey);
console.log('── evaluator ──');
console.log('VITE_EVALUATOR_NAME=rail-evaluator');
console.log('VITE_EVALUATOR_EVM=' + privateKeyToAccount(ekey).address);
console.log('VITE_EVALUATOR_NOSTR=' + e.pubkey);
