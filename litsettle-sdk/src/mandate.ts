import type { Mandate, MandateViolation, PaymentSpec, ServiceRequest } from './types.js';
import { asHex, timestampMs } from './utils.js';

export class MandateGate {
  private mandate: Mandate;
  private spentToday: Map<string, bigint> = new Map(); // day bucket -> total spent
  private violations: MandateViolation[] = [];

  constructor(mandate: Mandate) {
    this.mandate = mandate;
  }

  getMandate(): Mandate {
    return { ...this.mandate };
  }

  getViolations(): MandateViolation[] {
    return [...this.violations];
  }

  /** Call before any lock/send. Returns true if allowed. */
  canLock(req: ServiceRequest, amountBaseUnits: string): { allowed: boolean; violation?: MandateViolation } {
    const amount = BigInt(amountBaseUnits);
    const maxPerJob = BigInt(this.mandate.maxPerJob);
    if (amount > maxPerJob) {
      return this.reject('max_per_job', amountBaseUnits, this.mandate.maxPerJob);
    }

    if (this.mandate.allowedEvaluators?.length) {
      if (!this.mandate.allowedEvaluators.includes(req.evaluatorPubkey)) {
        return this.reject('allowed_evaluators', req.evaluatorPubkey, this.mandate.allowedEvaluators.join(','));
      }
    }

    if (this.mandate.allowedJobTypes?.length) {
      if (!this.mandate.allowedJobTypes.includes(req.spec.jobType)) {
        return this.reject('allowed_job_types', req.spec.jobType, this.mandate.allowedJobTypes.join(','));
      }
    }

    if (this.mandate.allowedCounterparties?.length) {
      const counterparty = req.providerPubkey ?? req.evaluatorPubkey;
      if (!this.mandate.allowedCounterparties.includes(counterparty)) {
        return this.reject('allowed_counterparties', counterparty, this.mandate.allowedCounterparties.join(','));
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const spent = this.spentToday.get(today) ?? 0n;
    const dailyBudget = BigInt(this.mandate.dailyBudget);
    if (spent + amount > dailyBudget) {
      return this.reject('daily_budget', String(spent + amount), this.mandate.dailyBudget);
    }

    return { allowed: true };
  }

  /** Record a successful spend for daily-budget accounting. */
  recordSpend(amountBaseUnits: string) {
    const today = new Date().toISOString().slice(0, 10);
    const current = this.spentToday.get(today) ?? 0n;
    this.spentToday.set(today, current + BigInt(amountBaseUnits));
  }

  private reject(rule: string, attempted: string, limit: string): { allowed: false; violation: MandateViolation } {
    const violation: MandateViolation = {
      rule,
      attempted,
      limit,
      timestamp: timestampMs(),
    };
    this.violations.push(violation);
    return { allowed: false, violation };
  }
}

export function createDefaultMandate(): Mandate {
  return {
    maxPerJob: '1000000000000000000', // 1 UCT at 18 decimals
    dailyBudget: '5000000000000000000', // 5 UCT
  };
}
