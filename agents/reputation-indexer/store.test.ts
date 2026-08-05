import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReputationStore, computeReputation, type ReputationFact } from './store.js';

function fact(overrides: Partial<ReputationFact> = {}): ReputationFact {
  return {
    receiptId: Math.random().toString(36).slice(2),
    requestId: 'req-1',
    provider: '@provider_a',
    providerPubkey: 'pk-a',
    client: 'pk-client',
    evaluator: 'pk-eval',
    outcome: 'settled',
    amount: '1000000',
    coinId: 'UCT',
    jobType: 'csv-normalize',
    settledAt: Date.now(),
    ...overrides,
  };
}

test('computeReputation aggregates outcomes', () => {
  const facts = [
    fact({ outcome: 'settled', amount: '1000000' }),
    fact({ outcome: 'settled', amount: '2000000', jobType: 'merkle-root' }),
    fact({ outcome: 'dishonored' }),
    fact({ outcome: 'expired' }),
  ];
  const rep = computeReputation('@provider_a', facts);
  assert.equal(rep.settledCount, 2);
  assert.equal(rep.dishonoredCount, 1);
  assert.equal(rep.expiredCount, 1);
  assert.equal(rep.totalOutcomes, 4);
  assert.equal(rep.successRate, 0.5);
  assert.equal(rep.totalSettledValue['UCT'], '3000000');
  assert.equal(rep.jobsByType['csv-normalize'], 1);
  assert.equal(rep.jobsByType['merkle-root'], 1);
});

test('store is idempotent by receiptId and persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ussp-rep-'));
  const file = path.join(dir, 'facts.json');
  const store = new ReputationStore(file);
  const f = fact({ receiptId: 'r-1' });
  assert.equal(store.addFact(f), true);
  assert.equal(store.addFact(f), false);
  assert.equal(store.getFacts().length, 1);

  const reloaded = new ReputationStore(file);
  assert.equal(reloaded.getFacts().length, 1);
});

test('leaderboard sorts by settled count then success rate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ussp-rep-'));
  const store = new ReputationStore(path.join(dir, 'facts.json'));
  store.addFact(fact({ provider: '@a', providerPubkey: 'a', receiptId: '1' }));
  store.addFact(fact({ provider: '@b', providerPubkey: 'b', receiptId: '2' }));
  store.addFact(fact({ provider: '@b', providerPubkey: 'b', receiptId: '3' }));
  store.addFact(fact({ provider: '@b', providerPubkey: 'b', receiptId: '4', outcome: 'dishonored' }));
  const board = store.getLeaderboard();
  assert.equal(board[0].agent, '@b');
  assert.equal(board[0].settledCount, 2);
  assert.equal(board[0].successRate, 2 / 3);
  assert.equal(board[1].agent, '@a');
});

test('getReputation returns null for unknown agent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ussp-rep-'));
  const store = new ReputationStore(path.join(dir, 'facts.json'));
  assert.equal(store.getReputation('@ghost'), null);
});
