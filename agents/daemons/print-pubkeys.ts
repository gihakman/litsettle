// Ops utility: print the production daemons' pubkeys (needed by the dApp config).
// Run with daemons stopped:  npx tsx daemons/print-pubkeys.ts

import { bootAgent, agentIdentity } from '../common/agent.js';
import { PROD } from './config.js';

async function main() {
  const provider = await bootAgent({
    name: 'provider',
    nametag: PROD.providerNametag,
    rootDir: PROD.rootDir,
    deviceId: 'provider-main',
  });
  const evaluator = await bootAgent({
    name: 'evaluator',
    nametag: PROD.evaluatorNametag,
    rootDir: PROD.rootDir,
    deviceId: 'evaluator-main',
  });
  console.log(`PROVIDER_PUBKEY=${agentIdentity(provider).chainPubkey}`);
  console.log(`EVALUATOR_PUBKEY=${agentIdentity(evaluator).chainPubkey}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
