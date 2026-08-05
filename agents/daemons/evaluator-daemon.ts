// USSP+ evaluator daemon — always-on.
// Re-executes every submission and signs an attestation: ok or mismatch.
// The escrow daemon settles (or refunds) against this signature.

import {
  canonicalJson,
  computeAttestationId,
  createDefaultJobRegistry,
  nowSeconds,
  type Attestation,
  type ServiceRequest,
  type ServiceSubmission,
} from 'ussp-sdk';
import { bootAgent, agentIdentity } from '../common/agent.js';
import { sendJson } from '../common/runtime.js';
import { PROD } from './config.js';

type SubmissionMsg = ServiceSubmission & {
  input: unknown;
  request: ServiceRequest;
};

async function main() {
  console.log('[evaluator] booting evaluator daemon…');
  const sphere = await bootAgent({
    name: 'evaluator',
    nametag: PROD.evaluatorNametag,
    rootDir: PROD.rootDir,
    deviceId: 'evaluator-main',
  });
  const id = agentIdentity(sphere);
  const registry = createDefaultJobRegistry();
  console.log(`[evaluator] online as ${id.nametag} — listening for submissions`);

  sphere.communications.onDirectMessage(async (msg) => {
    let payload: any;
    try {
      payload = JSON.parse(msg.content);
    } catch {
      return;
    }
    if (payload?.kind !== 'ussp/submission') return;
    const data = payload.data as SubmissionMsg;
    const { input, request, ...submission } = data;
    const tag = `[evaluator] ${submission.requestId?.slice(0, 12)}…`;

    if (!request?.spec || !input) {
      console.warn(`${tag} malformed submission — missing spec or input`);
      return;
    }
    if (request.evaluatorNametag !== id.nametag) {
      console.log(`${tag} designated evaluator is ${request.evaluatorNametag} — ignored`);
      return;
    }

    try {
      const verified = await registry.verify(request.spec, submission.executionReceipt, input);
      console.log(`${tag} re-execution verify: ${verified ? 'MATCH' : 'MISMATCH'}`);

      const attBase: Omit<Attestation, 'attestationId'> = {
        requestId: submission.requestId,
        submissionHash: submission.submissionHash,
        verdict: verified ? 'ok' : 'no',
        evaluatorPubkey: id.chainPubkey!,
        evaluatorNametag: id.nametag,
        attestedAt: nowSeconds(),
      };
      const attestation: Attestation = { ...attBase, attestationId: computeAttestationId(attBase) };
      const signature = await sphere.signMessage(canonicalJson(attestation));

      await sendJson(sphere, PROD.escrowNametag, {
        kind: 'ussp/attestation',
        data: { ...attestation, signature, request, submission },
      });
      console.log(`${tag} attestation (${attestation.verdict}) signed → ${PROD.escrowNametag}`);
    } catch (err: any) {
      console.error(`${tag} evaluation failed: ${err?.message ?? err}`);
    }
  });
}

main().catch((err) => {
  console.error('[evaluator] fatal', err);
  process.exit(1);
});
