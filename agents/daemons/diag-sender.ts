import { bootAgent } from '../common/agent.js';
import { uctBalance, sleep } from '../common/runtime.js';
import { PROD } from './config.js';

async function main() {
  for (const run of ['dqukn1', 'dqurok']) {
    const s = await bootAgent({ name: `hireclient-${run}`, nametag: `ussp_hire_${run}`, rootDir: PROD.rootDir, deviceId: `hire-${run}` });
    const bal = await uctBalance(s);
    const resumed = await s.payments.resumeOpenIntents();
    console.log(`[diag] ${run}: balance=${bal} resumed=${JSON.stringify(resumed)?.slice(0, 200)}`);
    await sleep(3000);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
