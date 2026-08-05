import fs from 'node:fs';
import path from 'node:path';
import type { Outcome } from 'ussp-sdk';

export interface ReputationFact {
  receiptId: string;
  requestId: string;
  provider: string; // nametag or pubkey
  providerPubkey: string;
  client: string;
  evaluator: string;
  outcome: Outcome;
  amount: string;
  coinId: string;
  jobType?: string;
  settledAt: number;
}

export interface AgentReputation {
  agent: string;
  pubkey: string;
  settledCount: number;
  dishonoredCount: number;
  expiredCount: number;
  refundedCount: number;
  contestedCount: number;
  totalOutcomes: number;
  successRate: number; // 0..1
  totalSettledValue: Record<string, string>; // coinId -> base units summed as decimal string
  jobsByType: Record<string, number>;
  firstSeenAt: number;
  lastSeenAt: number;
}

export class ReputationStore {
  private facts: ReputationFact[] = [];
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.load();
  }

  private load() {
    try {
      this.facts = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      this.facts = [];
    }
  }

  private persist() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.facts, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  /** Idempotent insert keyed by receiptId. Returns true if newly added. */
  addFact(fact: ReputationFact): boolean {
    if (this.facts.some((f) => f.receiptId === fact.receiptId)) return false;
    this.facts.push(fact);
    this.persist();
    return true;
  }

  getFacts(limit = 100): ReputationFact[] {
    return [...this.facts].sort((a, b) => b.settledAt - a.settledAt).slice(0, limit);
  }

  getReputation(agent: string): AgentReputation | null {
    const mine = this.facts.filter((f) => f.provider === agent || f.providerPubkey === agent);
    if (mine.length === 0) return null;
    return computeReputation(agent, mine);
  }

  getLeaderboard(limit = 50): AgentReputation[] {
    const byAgent = new Map<string, ReputationFact[]>();
    for (const f of this.facts) {
      const key = f.provider;
      const list = byAgent.get(key) ?? [];
      list.push(f);
      byAgent.set(key, list);
    }
    return [...byAgent.entries()]
      .map(([agent, facts]) => computeReputation(agent, facts))
      .sort((a, b) => b.settledCount - a.settledCount || b.successRate - a.successRate)
      .slice(0, limit);
  }
}

export function computeReputation(agent: string, facts: ReputationFact[]): AgentReputation {
  const settled = facts.filter((f) => f.outcome === 'settled');
  const totalSettledValue: Record<string, string> = {};
  for (const f of settled) {
    const cur = BigInt(totalSettledValue[f.coinId] ?? '0');
    totalSettledValue[f.coinId] = (cur + BigInt(f.amount)).toString();
  }
  const jobsByType: Record<string, number> = {};
  for (const f of settled) {
    if (f.jobType) jobsByType[f.jobType] = (jobsByType[f.jobType] ?? 0) + 1;
  }
  const total = facts.length;
  return {
    agent,
    pubkey: facts[0]?.providerPubkey ?? '',
    settledCount: settled.length,
    dishonoredCount: facts.filter((f) => f.outcome === 'dishonored').length,
    expiredCount: facts.filter((f) => f.outcome === 'expired').length,
    refundedCount: facts.filter((f) => f.outcome === 'refunded').length,
    contestedCount: facts.filter((f) => f.outcome === 'contested').length,
    totalOutcomes: total,
    successRate: total === 0 ? 0 : settled.length / total,
    totalSettledValue,
    jobsByType,
    firstSeenAt: Math.min(...facts.map((f) => f.settledAt)),
    lastSeenAt: Math.max(...facts.map((f) => f.settledAt)),
  };
}
