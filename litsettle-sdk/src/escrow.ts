import type { Outcome, ServiceRequest, ServiceStatus } from './types.js';
import { nowSeconds } from './utils.js';

export interface EscrowState {
  requestId: string;
  status: ServiceStatus;
  /** Payment locked by client (tx id / token id from Sphere) */
  lockRef?: string;
  /** Provider who accepted (or first claimant in bounty) */
  providerPubkey?: string;
  /** Submission hash, if any */
  submissionHash?: string;
  /** Attestation id, if any */
  attestationId?: string;
  /** Final outcome */
  outcome?: Outcome;
  /** Unix seconds when last updated */
  updatedAt: number;
}

export const validTransitions: Record<ServiceStatus, ServiceStatus[]> = {
  open: ['funded', 'cancelled'],
  funded: ['accepted', 'cancelled', 'expired'],
  accepted: ['submitted', 'cancelled', 'expired'],
  submitted: ['attested_ok', 'attested_no', 'expired'],
  attested_ok: ['settled', 'expired'],
  attested_no: ['submitted', 'expired'], // provider may re-submit
  settled: [], // terminal
  cancelled: [], // terminal
  expired: [], // terminal
};

export class EscrowStateMachine {
  private state: EscrowState;
  private history: EscrowState[] = [];

  constructor(requestId: string) {
    this.state = { requestId, status: 'open', updatedAt: nowSeconds() };
  }

  getState(): EscrowState {
    return { ...this.state };
  }

  getHistory(): EscrowState[] {
    return this.history.map((s) => ({ ...s }));
  }

  private transition(to: ServiceStatus, extra?: Partial<EscrowState>) {
    const allowed = validTransitions[this.state.status];
    if (!allowed.includes(to)) {
      throw new Error(
        `Invalid transition: ${this.state.status} -> ${to} for request ${this.state.requestId}`,
      );
    }
    this.history.push({ ...this.state });
    this.state = { ...this.state, status: to, updatedAt: nowSeconds(), ...extra };
  }

  lock(lockRef: string) {
    this.transition('funded', { lockRef });
  }

  accept(providerPubkey: string) {
    this.transition('accepted', { providerPubkey });
  }

  submit(submissionHash: string) {
    this.transition('submitted', { submissionHash });
  }

  attestOk(attestationId: string) {
    this.transition('attested_ok', { attestationId });
  }

  attestNo() {
    this.transition('attested_no');
  }

  settle(outcome: Outcome = 'settled') {
    this.transition('settled', { outcome });
  }

  cancel(outcome: Outcome = 'refunded') {
    this.transition('cancelled', { outcome });
  }

  expire(outcome: Outcome = 'expired') {
    this.transition('expired', { outcome });
  }

  /** Re-submit after attested_no: returns to submitted */
  resubmit(submissionHash: string) {
    if (this.state.status !== 'attested_no') {
      throw new Error(`Cannot resubmit from status ${this.state.status}`);
    }
    this.transition('submitted', { submissionHash });
  }
}

/** Pure helper: determine if a request is refundable based on current state and timelocks. */
export function isRefundable(req: ServiceRequest, state: EscrowState, now = nowSeconds()): boolean {
  if (state.status === 'settled' || state.status === 'cancelled' || state.status === 'expired') {
    return false;
  }
  return now >= req.refundTimelockUnix;
}

/** Pure helper: determine if a request has expired based on deadline. */
export function isExpired(req: ServiceRequest, state: EscrowState, now = nowSeconds()): boolean {
  if (state.status === 'settled' || state.status === 'cancelled' || state.status === 'expired') {
    return false;
  }
  return now >= req.deadlineUnix;
}
