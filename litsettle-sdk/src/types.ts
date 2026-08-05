// Core types for USSP+ — the service-settlement protocol on Unicity.

export type EvaluationMethod = 'auto' | 'human' | 'ai_jury';

export type JobType = 'csv-normalize' | 'merkle-root' | 'hash-preimage' | string;

export type ServiceMode = 'directed' | 'bounty';

export type Outcome = 'settled' | 'dishonored' | 'expired' | 'refunded' | 'contested';

export type ServiceStatus =
  | 'open'
  | 'funded'
  | 'accepted'
  | 'submitted'
  | 'attested_ok'
  | 'attested_no'
  | 'settled'
  | 'cancelled'
  | 'expired';

export interface PaymentSpec {
  coinId: string;
  amount: string; // decimal string in base units
}

export interface ServiceSpec {
  /** Content-addressed hash of the canonical spec JSON */
  specHash: string;
  /** Human-readable description of the work required */
  description: string;
  /** Job type — determines how the evaluator verifies */
  jobType: JobType;
  /** Job-type-specific parameters (e.g. CSV schema, target hash, difficulty) */
  params: Record<string, unknown>;
  /** Optional: reference URL or CID of full spec document */
  specCid?: string;
}

export interface ServiceAcceptance {
  requestId: string;
  providerPubkey: string;
  providerNametag?: string;
  clientPubkey: string;
  /** Unix seconds when accepted */
  acceptedAt: number;
}

export interface ServiceRequest {
  /** `sha256(canonical(ServiceRequest))` — stable ID */
  requestId: string;
  /** 'directed' (one provider) or 'bounty' (first valid claim wins) */
  mode: ServiceMode;
  /** Client identity */
  clientPubkey: string;
  clientNametag?: string;
  /** Provider identity (directed mode) or null (bounty) */
  providerPubkey?: string;
  providerNametag?: string;
  /** Service specification */
  spec: ServiceSpec;
  /** Payment locked for this service */
  payment: PaymentSpec;
  /** Evaluator that decides if work is acceptable */
  evaluatorPubkey: string;
  evaluatorNametag?: string;
  /** Evaluation method */
  evaluationMethod: EvaluationMethod;
  /** Unix seconds by which work must be submitted */
  deadlineUnix: number;
  /** Unix seconds after which client may unilaterally refund */
  refundTimelockUnix: number;
  /** Unix seconds by which evaluator must respond */
  attestationWindowUnix: number;
  /** Optional fallback evaluator (directed mode) */
  fallbackEvaluatorPubkey?: string;
  /** Random 32-byte hex salt (anti-replay) */
  salt: string;
  /** Unix seconds when created */
  createdAt: number;
}

export interface ServiceSubmission {
  /** `sha256(canonical(submission_metadata) ‖ aos_audit_head)` */
  submissionHash: string;
  requestId: string;
  providerPubkey: string;
  providerNametag?: string;
  /** Reference to the work artifact (CID, URL, or inline small payload) */
  workArtifactRef: string;
  /** Structured execution receipt: proves what was actually computed */
  executionReceipt: ExecutionReceipt;
  /** Optional: AOS audit chain head hash */
  auditHead?: string;
  /** Unix seconds when submitted */
  submittedAt: number;
}

export interface ExecutionReceipt {
  /** sha256(canonical(job spec)) */
  specHash: string;
  /** Merkle root of the ordered computation steps */
  stepsMerkleRoot: string;
  /** sha256(canonical(final output)) */
  outputHash: string;
  /** Unix seconds when the execution completed */
  completedAt: number;
}

export interface Attestation {
  /** `sha256(evaluator_pubkey ‖ submission_hash ‖ spec_hash ‖ verdict)` */
  attestationId: string;
  requestId: string;
  submissionHash: string;
  /** 'ok' | 'no' | 'inconclusive' */
  verdict: 'ok' | 'no' | 'inconclusive';
  /** Reason / rubric score hash */
  reasonHash?: string;
  evaluatorPubkey: string;
  evaluatorNametag?: string;
  /** Unix seconds when attested */
  attestedAt: number;
}

export interface SettlementReceipt {
  /** sha256(canonical(SettlementReceipt)) */
  receiptId: string;
  requestId: string;
  /** The final outcome */
  outcome: Outcome;
  /** Payment that moved */
  payment: PaymentSpec;
  /** Who paid */
  clientPubkey: string;
  clientNametag?: string;
  /** Who did the work */
  providerPubkey: string;
  providerNametag?: string;
  /** Who attested */
  evaluatorPubkey: string;
  evaluatorNametag?: string;
  /** Submission that was attested, if applicable */
  submissionHash?: string;
  /** Unix seconds when receipt was published */
  settledAt: number;
  /** Signatures from client and provider (escrow co-signs on behalf of client when needed) */
  signatures: Record<string, string>;
}

export interface ServiceListing {
  /** Provider identity */
  providerPubkey: string;
  providerNametag?: string;
  /** Service description */
  spec: ServiceSpec;
  /** Fixed price or minimum bounty */
  payment: PaymentSpec;
  /** Expiry in days (market intent field) */
  expiresInDays: number;
  /** Nostr market intent ID, if posted */
  marketIntentId?: string;
}

export interface Mandate {
  /** Max base units that can be locked in a single job */
  maxPerJob: string;
  /** Max base units that can be spent in any rolling 24h window */
  dailyBudget: string;
  /** Allowed evaluators (empty = any) */
  allowedEvaluators?: string[];
  /** Allowed job types (empty = any) */
  allowedJobTypes?: JobType[];
  /** Allowed counterparties (empty = any) */
  allowedCounterparties?: string[];
}

export interface MandateViolation {
  /** Which rule was violated */
  rule: string;
  /** What the agent attempted */
  attempted: string;
  /** The limit that was exceeded */
  limit: string;
  /** Unix ms when the gate fired */
  timestamp: number;
}

export interface DisputeNote {
  requestId: string;
  partyPubkey: string;
  /** Free-text dispute summary */
  note: string;
  /** Unix seconds when posted */
  postedAt: number;
}
