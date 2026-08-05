// Shared runtime helpers for USSP+ demo scripts.
import type { Sphere, DirectMessage } from '@unicitylabs/sphere-sdk';
import { TokenRegistry } from '@unicitylabs/sphere-sdk';

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function uctBalance(sphere: Sphere): Promise<bigint> {
  const assets = await sphere.payments.getAssets();
  const uct = assets.find((a) => a.symbol === 'UCT');
  return uct ? BigInt(uct.totalAmount) : 0n;
}

export async function syncWallet(sphere: Sphere, rounds = 3, delayMs = 4000): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await sphere.payments.receive();
    await sphere.payments.resumeOpenIntents();
    await sleep(delayMs);
  }
}

export function waitForDM(
  sphere: Sphere,
  match: (payload: any) => boolean,
  label: string,
  timeoutMs = 90_000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`timeout waiting for DM: ${label}`));
    }, timeoutMs);
    const unsub = sphere.communications.onDirectMessage((msg: DirectMessage) => {
      try {
        const payload = JSON.parse(msg.content);
        if (match(payload)) {
          clearTimeout(timer);
          unsub();
          resolve(payload);
        }
      } catch {
        // not JSON — ignore
      }
    });
  });
}

export async function sendJson(sphere: Sphere, recipient: string, payload: unknown): Promise<void> {
  await sphere.communications.sendDM(recipient, JSON.stringify(payload));
}

export async function topUpIfNeeded(sphere: Sphere, minBaseUnits: bigint): Promise<void> {
  await syncWallet(sphere, 1, 2000);
  let bal = await uctBalance(sphere);
  while (bal < minBaseUnits) {
    const coinId = TokenRegistry.getInstance().getCoinIdBySymbol('UCT')!;
    const res = await sphere.payments.mintFungibleToken(coinId, 10_000_000n);
    if (!res.success) {
      console.log(`  ℹ️  mint throttled (${res.error}); waiting 10s`);
      await sleep(10_000);
      continue;
    }
    console.log(`  ✅ minted 10 UCT`);
    await syncWallet(sphere, 1, 2000);
    bal = await uctBalance(sphere);
  }
}
