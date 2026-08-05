import type {
  Attestation,
  ExecutionReceipt,
  ServiceRequest,
  ServiceSubmission,
  SettlementReceipt,
} from './types.js';
import { asHex, canonicalHash, canonicalJson, sha256, timestampMs } from './utils.js';

export function createExecutionReceipt(
  specHash: string,
  steps: unknown[],
  output: unknown,
): ExecutionReceipt {
  const stepsMerkleRoot = computeStepsMerkleRoot(steps);
  return {
    specHash,
    stepsMerkleRoot,
    outputHash: canonicalHash(output),
    completedAt: timestampMs(),
  };
}

export function verifyExecutionReceipt(
  receipt: ExecutionReceipt,
  specHash: string,
  steps: unknown[],
  output: unknown,
): boolean {
  if (receipt.specHash !== specHash) return false;
  if (receipt.stepsMerkleRoot !== computeStepsMerkleRoot(steps)) return false;
  if (receipt.outputHash !== canonicalHash(output)) return false;
  return true;
}

function computeStepsMerkleRoot(steps: unknown[]): string {
  if (steps.length === 0) return sha256('');
  const hashes = steps.map((step) => canonicalHash(step));
  // Simple bottom-up Merkle root
  while (hashes.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < hashes.length; i += 2) {
      const left = hashes[i];
      const right = hashes[i + 1] ?? left;
      next.push(sha256(left + right));
    }
    hashes.length = 0;
    hashes.push(...next);
  }
  return hashes[0];
}

export function createSettlementReceipt(
  req: ServiceRequest,
  submission: ServiceSubmission,
  attestation: Attestation,
  outcome: SettlementReceipt['outcome'] = 'settled',
): Omit<SettlementReceipt, 'receiptId' | 'signatures'> {
  return {
    requestId: req.requestId,
    outcome,
    payment: req.payment,
    clientPubkey: req.clientPubkey,
    clientNametag: req.clientNametag,
    providerPubkey: submission.providerPubkey,
    providerNametag: submission.providerNametag,
    evaluatorPubkey: attestation.evaluatorPubkey,
    evaluatorNametag: attestation.evaluatorNametag,
    submissionHash: submission.submissionHash,
    settledAt: timestampMs(),
  };
}

export function computeSettlementReceiptId(
  receipt: Omit<SettlementReceipt, 'receiptId'>,
): string {
  return canonicalHash({
    requestId: receipt.requestId,
    outcome: receipt.outcome,
    payment: receipt.payment,
    clientPubkey: receipt.clientPubkey,
    providerPubkey: receipt.providerPubkey,
    evaluatorPubkey: receipt.evaluatorPubkey,
    submissionHash: receipt.submissionHash,
    settledAt: receipt.settledAt,
  });
}

export function signSettlementReceipt(
  receipt: SettlementReceipt,
  pubkey: string,
  signMessage: (message: string) => string | Promise<string>,
): Promise<SettlementReceipt> {
  const message = canonicalJson(receipt);
  const signature = signMessage(message);
  return Promise.resolve(signature).then((sig) => {
    receipt.signatures[asHex(pubkey)] = sig;
    return receipt;
  });
}

export function verifySettlementReceiptSignature(
  receipt: SettlementReceipt,
  pubkey: string,
  verifyMessage: (message: string, signature: string) => boolean | Promise<boolean>,
): Promise<boolean> {
  const message = canonicalJson(receipt);
  const signature = receipt.signatures[asHex(pubkey)];
  if (!signature) return Promise.resolve(false);
  return Promise.resolve(verifyMessage(message, signature));
}
