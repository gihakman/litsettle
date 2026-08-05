// B1 verification helper: the original hire-sim (ca3dde77…) exited after its
// 10-minute receipt timeout, but the wallet-api delivery of the lock can take
// 30–60 min for a fresh wallet. Re-boot the same sender wallet and keep its
// open-intent pipeline alive until the escrow sees the lock.
import { bootAgent } from '../common/agent.js';
import { sleep, syncWallet } from '../common/runtime.js';

async function main() {
  const sphere = await bootAgent({
    name: 'hireclient-eu80d4',
    nametag: 'ussp_hire_eu80d4',
    rootDir: './agent-wallets/prod',
    deviceId: 'hire-eu80d4',
  });
  await syncWallet(sphere, 1, 2000);
  console.log('[resume-sender] re-booted ussp_hire_eu80d4 — keeping resumeOpenIntents alive for lock ca3dde77...');
  for (;;) {
    try {
      await sphere.payments.resumeOpenIntents();
    } catch (e: any) {
      console.warn('[resume-sender] resume error:', e?.message ?? e);
    }
    await sleep(5000);
  }
}

main().catch((err) => {
  console.error('[resume-sender] fatal', err);
  process.exit(1);
});
