// One-off: verify a browser-deployed agent is addressable by nametag —
// boots a verifier wallet on the daemon rail and sends a benign ping DM.
// If sendDM resolves and delivers, hire-by-name works for this agent.
import { bootAgent } from '../common/agent.js';
import { sendJson } from '../common/runtime.js';

const nametag = process.argv[2];
if (!nametag) { console.error('usage: verify-nametag <nametag>'); process.exit(2); }

const sphere = await bootAgent({
  name: 'nametag-verifier',
  nametag: 'ussp_verifier_tmp',
  rootDir: './agent-wallets/tmp',
  deviceId: 'verifier-tmp',
});

try {
  await sendJson(sphere, nametag, { kind: 'ussp/ping', data: { from: 'deploy-verification', ts: Date.now() } });
  console.log(`[verify] DM to @${nametag} SENT — nametag resolves on the rail`);
  process.exit(0);
} catch (e: any) {
  console.log(`[verify] DM to @${nametag} FAILED:`, e?.message ?? e);
  process.exit(1);
}
