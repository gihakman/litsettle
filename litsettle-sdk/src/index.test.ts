import { describe, it, expect } from 'vitest';
import {
  UsspKinds,
  canonicalHash,
  sha256,
  randomHex,
  nowSeconds,
} from './utils.js';
import {
  computeRequestId,
  buildServiceRequestEvent,
  buildServiceSubmissionEvent,
  buildAttestationEvent,
  buildSettlementReceiptEvent,
} from './workorder.js';
import { EscrowStateMachine, isRefundable, isExpired } from './escrow.js';
import { createExecutionReceipt, verifyExecutionReceipt, createSettlementReceipt, computeSettlementReceiptId } from './receipts.js';
import { MandateGate, createDefaultMandate } from './mandate.js';
import { createDefaultJobRegistry } from './jobs.js';
import type { ServiceRequest, ServiceSpec } from './types.js';

// ─── Fixtures ──────────────────────────────────────────────────────────────

const spec: ServiceSpec = {
  specHash: sha256('csv spec v1'),
  description: 'Normalize a CSV to canonical JSON',
  jobType: 'csv-normalize',
  params: {},
};

function makeRequest(overrides: Partial<ServiceRequest> = {}): ServiceRequest {
  const base: Omit<ServiceRequest, 'requestId'> = {
    mode: 'directed',
    clientPubkey: 'aa'.repeat(33),
    providerPubkey: 'bb'.repeat(33),
    spec,
    payment: { coinId: 'UCT', amount: '1000000' },
    evaluatorPubkey: 'cc'.repeat(33),
    evaluationMethod: 'auto',
    deadlineUnix: nowSeconds() + 86400,
    refundTimelockUnix: nowSeconds() + 43200,
    attestationWindowUnix: nowSeconds() + 46800,
    salt: randomHex(32),
    createdAt: nowSeconds(),
    ...overrides,
  };
  return { ...base, requestId: computeRequestId(base) };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('utils', () => {
  it('canonicalHash is deterministic', () => {
    const a = canonicalHash({ b: 2, a: 1 });
    const b = canonicalHash({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });
});

describe('workorder protocol', () => {
  it('computes stable request ids', () => {
    const req = makeRequest();
    const { requestId, ...rest } = req;
    expect(computeRequestId(rest)).toBe(requestId);
  });

  it('builds a kind-9000 service request event with required tags', () => {
    const req = makeRequest();
    const ev = buildServiceRequestEvent(req, 'sig');
    expect(ev.kind).toBe(UsspKinds.SERVICE_REQUEST);
    const tagMap = Object.fromEntries(ev.tags.filter(t => t.length === 2).map(t => [t[0], t[1]]));
    expect(tagMap['d']).toBe(req.requestId);
    expect(tagMap['mode']).toBe('directed');
    expect(tagMap['coin']).toBe('UCT');
    expect(tagMap['amount']).toBe('1000000');
    expect(tagMap['eval_method']).toBe('auto');
  });

  it('bounty mode encodes provider as "bounty"', () => {
    const req = makeRequest({ mode: 'bounty', providerPubkey: undefined });
    const ev = buildServiceRequestEvent(req, 'sig');
    const pTag = ev.tags.find(t => t[0] === 'p');
    expect(pTag?.[1]).toBe('bounty');
  });

  it('builds submission, attestation, receipt events at the right kinds', () => {
    const req = makeRequest();
    const receipt = createExecutionReceipt(spec.specHash, ['a', 'b'], { ok: true });
    const sub = {
      submissionHash: sha256('sub'),
      requestId: req.requestId,
      providerPubkey: req.providerPubkey!,
      workArtifactRef: 'ipfs://x',
      executionReceipt: receipt,
      submittedAt: nowSeconds(),
    };
    expect(buildServiceSubmissionEvent(sub, 'sig').kind).toBe(UsspKinds.SERVICE_SUBMISSION);

    const att = {
      attestationId: sha256('att'),
      requestId: req.requestId,
      submissionHash: sub.submissionHash,
      verdict: 'ok' as const,
      evaluatorPubkey: req.evaluatorPubkey,
      attestedAt: nowSeconds(),
    };
    expect(buildAttestationEvent(att, 'sig').kind).toBe(UsspKinds.ATTESTATION);

    const receiptDraft = createSettlementReceipt(req, sub, att);
    const settlement = { ...receiptDraft, signatures: {}, receiptId: computeSettlementReceiptId({ ...receiptDraft, signatures: {} }) };
    expect(buildSettlementReceiptEvent(settlement, { [req.clientPubkey]: 'sig1' }).kind).toBe(UsspKinds.SETTLEMENT_RECEIPT);
  });
});

describe('escrow state machine', () => {
  it('follows the happy path open→funded→accepted→submitted→attested_ok→settled', () => {
    const sm = new EscrowStateMachine('req-1');
    sm.lock('lock-ref');
    sm.accept('provider');
    sm.submit('sub-hash');
    sm.attestOk('att-id');
    sm.settle();
    expect(sm.getState().status).toBe('settled');
    expect(sm.getHistory()).toHaveLength(5);
  });

  it('rejects invalid transitions', () => {
    const sm = new EscrowStateMachine('req-2');
    expect(() => sm.submit('x')).toThrow(/Invalid transition/);
    expect(() => sm.settle()).toThrow(/Invalid transition/);
  });

  it('allows resubmission after attested_no', () => {
    const sm = new EscrowStateMachine('req-3');
    sm.lock('l'); sm.accept('p'); sm.submit('s1'); sm.attestNo();
    sm.resubmit('s2');
    expect(sm.getState().status).toBe('submitted');
    expect(sm.getState().submissionHash).toBe('s2');
  });

  it('timelock helpers respect terminal states', () => {
    const req = makeRequest({ refundTimelockUnix: nowSeconds() - 10, deadlineUnix: nowSeconds() - 10 });
    const sm = new EscrowStateMachine(req.requestId);
    sm.lock('l');
    expect(isRefundable(req, sm.getState())).toBe(true);
    expect(isExpired(req, sm.getState())).toBe(true);
    sm.accept('p'); sm.submit('s'); sm.attestOk('a'); sm.settle();
    expect(isRefundable(req, sm.getState())).toBe(false);
    expect(isExpired(req, sm.getState())).toBe(false);
  });
});

describe('execution receipts', () => {
  it('creates and verifies a receipt', () => {
    const steps = [{ op: 'parse' }, { op: 'map' }];
    const output = [{ a: '1' }];
    const r = createExecutionReceipt(spec.specHash, steps, output);
    expect(verifyExecutionReceipt(r, spec.specHash, steps, output)).toBe(true);
  });

  it('rejects tampered output', () => {
    const steps = ['a'];
    const r = createExecutionReceipt(spec.specHash, steps, { a: '1' });
    expect(verifyExecutionReceipt(r, spec.specHash, steps, { a: '2' })).toBe(false);
  });
});

describe('mandate gate', () => {
  it('allows within limits and records spend', () => {
    const gate = new MandateGate({ maxPerJob: '1000', dailyBudget: '3000' });
    const req = makeRequest();
    expect(gate.canLock(req, '900').allowed).toBe(true);
    gate.recordSpend('900');
    expect(gate.canLock(req, '900').allowed).toBe(true);
  });

  it('blocks over max_per_job', () => {
    const gate = new MandateGate({ maxPerJob: '1000', dailyBudget: '10000' });
    const res = gate.canLock(makeRequest(), '1001');
    expect(res.allowed).toBe(false);
    expect(res.violation?.rule).toBe('max_per_job');
  });

  it('blocks over daily budget cumulatively', () => {
    const gate = new MandateGate({ maxPerJob: '1000', dailyBudget: '1500' });
    const req = makeRequest();
    gate.recordSpend('1000');
    const res = gate.canLock(req, '600');
    expect(res.allowed).toBe(false);
    expect(res.violation?.rule).toBe('daily_budget');
  });

  it('blocks disallowed evaluators, job types, counterparties', () => {
    const gate = new MandateGate({
      maxPerJob: '1000', dailyBudget: '10000',
      allowedEvaluators: ['trusted-eval'],
      allowedJobTypes: ['merkle-root'],
      allowedCounterparties: ['trusted-provider'],
    });
    const bad = makeRequest({ evaluatorPubkey: 'untrusted' });
    expect(gate.canLock(bad, '100').violation?.rule).toBe('allowed_evaluators');
    expect(gate.canLock(makeRequest({ evaluatorPubkey: 'trusted-eval' }), '100').violation?.rule).toBe('allowed_job_types');
    const req3 = makeRequest({ evaluatorPubkey: 'trusted-eval', providerPubkey: 'untrusted-provider' });
    req3.spec = { ...req3.spec, jobType: 'merkle-root' };
    expect(gate.canLock(req3, '100').violation?.rule).toBe('allowed_counterparties');
  });
});

describe('job registry', () => {
  it('runs and verifies csv-normalize', async () => {
    const reg = createDefaultJobRegistry();
    const input = 'name,age\nalice,30\nbob,25\n';
    const receipt = await reg.run(spec, input);
    expect(receipt.specHash).toBe(spec.specHash);
    expect(await reg.verify(spec, receipt, input)).toBe(true);
  });

  it('runs and verifies merkle-root', async () => {
    const reg = createDefaultJobRegistry();
    const mSpec: ServiceSpec = { specHash: sha256('merkle'), description: 'root', jobType: 'merkle-root', params: {} };
    const input = ['a', 'b', 'c'];
    const receipt = await reg.run(mSpec, input);
    expect(await reg.verify(mSpec, receipt, input)).toBe(true);
  });

  it('runs and verifies hash-preimage at low difficulty', async () => {
    const reg = createDefaultJobRegistry();
    const hSpec: ServiceSpec = { specHash: sha256('hp'), description: 'preimage', jobType: 'hash-preimage', params: { difficulty: 1 } };
    const receipt = await reg.run(hSpec, 'payload');
    expect(await reg.verify(hSpec, receipt, 'payload')).toBe(true);
  });

  it('rejects unknown job types', async () => {
    const reg = createDefaultJobRegistry();
    const bad: ServiceSpec = { specHash: 'x', description: 'x', jobType: 'unknown', params: {} };
    await expect(reg.run(bad, null)).rejects.toThrow(/Unknown job type/);
  });
});
