import type {
  Attestation,
  DisputeNote,
  ServiceAcceptance,
  ServiceListing,
  ServiceRequest,
  ServiceSubmission,
  SettlementReceipt,
} from './types.js';
import { UsspKinds, asHex, canonicalHash, nowSeconds, sha256 } from './utils.js';

// Protocol Nostr event kinds (kinds 9000-9011)
export { UsspKinds };

export interface NostrEventTemplate {
  kind: number;
  tags: string[][];
  content: string;
  created_at: number;
}

function tag(key: string, value?: string): string[] {
  return value === undefined ? [key] : [key, value];
}

export function buildServiceRequestEvent(
  req: ServiceRequest,
  clientSignature: string,
): NostrEventTemplate {
  return {
    kind: UsspKinds.SERVICE_REQUEST,
    tags: [
      ['d', req.requestId],
      ['p', req.providerPubkey ?? 'bounty'],
      ['client', req.clientPubkey, req.clientNametag ?? ''],
      ['evaluator', req.evaluatorPubkey, req.evaluatorNametag ?? ''],
      req.fallbackEvaluatorPubkey ? ['fallback_evaluator', req.fallbackEvaluatorPubkey] : ['fallback_evaluator', ''],
      ['spec_hash', req.spec.specHash],
      ['coin', req.payment.coinId],
      ['amount', req.payment.amount],
      ['mode', req.mode],
      ['eval_method', req.evaluationMethod],
      ['deadline', String(req.deadlineUnix)],
      ['refund_timelock', String(req.refundTimelockUnix)],
      ['attestation_window', String(req.attestationWindowUnix)],
      ['salt', req.salt],
      ['sig', clientSignature],
    ],
    content: JSON.stringify({ spec: req.spec }),
    created_at: req.createdAt,
  };
}

export function buildServiceAcceptanceEvent(
  req: ServiceRequest,
  providerSignature: string,
): NostrEventTemplate {
  return {
    kind: UsspKinds.SERVICE_ACCEPTANCE,
    tags: [
      ['d', req.requestId],
      ['p', req.clientPubkey],
      ['provider', req.providerPubkey ?? ''],
      ['sig', providerSignature],
    ],
    content: '',
    created_at: nowSeconds(),
  };
}

export function buildServiceSubmissionEvent(
  sub: ServiceSubmission,
  providerSignature: string,
): NostrEventTemplate {
  return {
    kind: UsspKinds.SERVICE_SUBMISSION,
    tags: [
      ['d', sub.submissionHash],
      ['e', sub.requestId, '', 'request'],
      ['provider', sub.providerPubkey],
      ['spec_hash', sub.executionReceipt.specHash],
      ['output_hash', sub.executionReceipt.outputHash],
      ['steps_root', sub.executionReceipt.stepsMerkleRoot],
      ['artifact', sub.workArtifactRef],
      ['audit_head', sub.auditHead ?? ''],
      ['sig', providerSignature],
    ],
    content: JSON.stringify({ executionReceipt: sub.executionReceipt }),
    created_at: sub.submittedAt,
  };
}

export function buildAttestationEvent(
  att: Attestation,
  evaluatorSignature: string,
): NostrEventTemplate {
  return {
    kind: UsspKinds.ATTESTATION,
    tags: [
      ['d', att.attestationId],
      ['e', att.requestId, '', 'request'],
      ['submission', att.submissionHash],
      ['evaluator', att.evaluatorPubkey],
      ['verdict', att.verdict],
      ['reason_hash', att.reasonHash ?? ''],
      ['sig', evaluatorSignature],
    ],
    content: '',
    created_at: att.attestedAt,
  };
}

export function buildSettlementReceiptEvent(
  receipt: SettlementReceipt,
  signatures: Record<string, string>,
): NostrEventTemplate {
  return {
    kind: UsspKinds.SETTLEMENT_RECEIPT,
    tags: [
      ['d', receipt.receiptId],
      ['e', receipt.requestId, '', 'request'],
      ['outcome', receipt.outcome],
      ['coin', receipt.payment.coinId],
      ['amount', receipt.payment.amount],
      ['client', receipt.clientPubkey],
      ['provider', receipt.providerPubkey],
      ['evaluator', receipt.evaluatorPubkey],
      ['submission', receipt.submissionHash ?? ''],
      ...Object.entries(signatures).map(([pubkey, sig]) => ['sig', asHex(pubkey), sig]),
    ],
    content: JSON.stringify(receipt),
    created_at: receipt.settledAt,
  };
}

export function buildServiceListingEvent(listing: ServiceListing): NostrEventTemplate {
  return {
    kind: UsspKinds.SERVICE_LISTING,
    tags: [
      ['provider', listing.providerPubkey, listing.providerNametag ?? ''],
      ['spec_hash', listing.spec.specHash],
      ['coin', listing.payment.coinId],
      ['amount', listing.payment.amount],
      ['expires', String(listing.expiresInDays)],
    ],
    content: JSON.stringify({ spec: listing.spec }),
    created_at: nowSeconds(),
  };
}

export function buildDisputeNoteEvent(note: DisputeNote, signature: string): NostrEventTemplate {
  return {
    kind: UsspKinds.DISPUTE_NOTE,
    tags: [
      ['e', note.requestId, '', 'request'],
      ['party', note.partyPubkey],
      ['sig', signature],
    ],
    content: note.note,
    created_at: note.postedAt,
  };
}

export function computeRequestId(req: Omit<ServiceRequest, 'requestId'>): string {
  const canonical = {
    mode: req.mode,
    clientPubkey: req.clientPubkey,
    providerPubkey: req.providerPubkey,
    spec: req.spec,
    payment: req.payment,
    evaluatorPubkey: req.evaluatorPubkey,
    evaluationMethod: req.evaluationMethod,
    deadlineUnix: req.deadlineUnix,
    refundTimelockUnix: req.refundTimelockUnix,
    attestationWindowUnix: req.attestationWindowUnix,
    fallbackEvaluatorPubkey: req.fallbackEvaluatorPubkey,
    salt: req.salt,
    createdAt: req.createdAt,
  };
  return canonicalHash(canonical);
}

export function computeSubmissionHash(sub: Omit<ServiceSubmission, 'submissionHash'>): string {
  return sha256(canonicalHash({
    requestId: sub.requestId,
    providerPubkey: sub.providerPubkey,
    workArtifactRef: sub.workArtifactRef,
    executionReceipt: sub.executionReceipt,
    auditHead: sub.auditHead,
    submittedAt: sub.submittedAt,
  }) + (sub.auditHead ?? ''));
}

export function computeAttestationId(att: Omit<Attestation, 'attestationId'>): string {
  return canonicalHash({
    evaluatorPubkey: att.evaluatorPubkey,
    submissionHash: att.submissionHash,
    specHash: att.verdict, // keep simple for now
    verdict: att.verdict,
    attestedAt: att.attestedAt,
  });
}
