/**
 * namePool — who sits at the office desks.
 *
 * 4 badges are PINNED to our real daemons (provably alive — they ARE the
 * rail). The rest rotate through REAL agent names from the market
 * feed. "Alive" proxy = the agent appears in the recent feed (re-checked
 * every 60s); a name that drops out of the window is treated as dead and
 * replaced by a fresh one — a new person sits at that desk.
 */
import { fetchAgentNames } from '../api';

/** engine cast label → our pinned daemon (pixtuoid short style) */
const PINNED: Record<string, string> = {
  'cc·api': 'lit·provider',
  'cx·webapp': 'lit·evaluator',
  'ag·infra': 'lit·escrow',
  'cw·data': 'lit·indexer',
};

const REFRESH_MS = 60_000;

let pool: string[] = [];
const assignments = new Map<string, string>();
let lastFetch = 0;

export async function refreshNamePool(): Promise<void> {
  if (Date.now() - lastFetch < REFRESH_MS) return;
  lastFetch = Date.now();
  try {
    const names = await fetchAgentNames(); // merged search(50)+recent, cleaned
    if (names.length > 0) pool = names;
    // evict stale ("dead") assignments — they get re-assigned fresh names
    for (const [label, name] of assignments) {
      if (!pool.includes(name)) assignments.delete(label);
    }
  } catch { /* market feed unreachable — keep the current pool */ }
}

/** Display name for an engine cast label (dot char stripped before lookup). */
export function nameFor(castLabel: string): string {
  if (PINNED[castLabel]) return PINNED[castLabel];
  const got = assignments.get(castLabel);
  if (got) return got;
  const used = new Set(assignments.values());
  const next = pool.find((n) => !used.has(n)) ?? castLabel; // fallback: engine's own label
  assignments.set(castLabel, next);
  return next;
}
