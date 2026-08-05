import { sha256 } from './utils.js';
import type { ExecutionReceipt, ServiceSpec } from './types.js';
import { createExecutionReceipt, verifyExecutionReceipt } from './receipts.js';

export type JobHandler = (params: Record<string, unknown>, input: unknown) => Promise<unknown>;
export type JobVerifier = (spec: ServiceSpec, receipt: ExecutionReceipt, input: unknown) => Promise<boolean>;

export interface JobDefinition {
  jobType: string;
  handler: JobHandler;
  verifier: JobVerifier;
}

export class JobRegistry {
  private jobs: Map<string, JobDefinition> = new Map();

  register(def: JobDefinition) {
    this.jobs.set(def.jobType, def);
  }

  get(jobType: string): JobDefinition | undefined {
    return this.jobs.get(jobType);
  }

  async run(spec: ServiceSpec, input: unknown): Promise<ExecutionReceipt> {
    const { receipt } = await this.runWithOutput(spec, input);
    return receipt;
  }

  /** Like run(), but also returns the raw job output — needed when the
   *  executor must deliver the result itself (e.g. DM it back to the client),
   *  not just its hash. */
  async runWithOutput(spec: ServiceSpec, input: unknown): Promise<{ receipt: ExecutionReceipt; output: unknown }> {
    const def = this.jobs.get(spec.jobType);
    if (!def) throw new Error(`Unknown job type: ${spec.jobType}`);
    const output = await def.handler(spec.params, input);
    const receipt = createExecutionReceipt(spec.specHash, [spec.params, input, output], output);
    return { receipt, output };
  }

  async verify(spec: ServiceSpec, receipt: ExecutionReceipt, input: unknown): Promise<boolean> {
    const def = this.jobs.get(spec.jobType);
    if (!def) throw new Error(`Unknown job type: ${spec.jobType}`);
    return def.verifier(spec, receipt, input);
  }
}

export function createDefaultJobRegistry(): JobRegistry {
  const registry = new JobRegistry();

  // Job 1: csv-normalize — parse CSV rows and output canonical JSON objects
  registry.register({
    jobType: 'csv-normalize',
    handler: async (params, input) => {
      const text = String(input);
      const rows = text.split('\n').map((line) => line.split(',').map((c) => c.trim()));
      const headers = rows[0];
      const out = rows.slice(1).filter((r) => r.length === headers.length).map((row) => {
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => { obj[h] = row[i]; });
        return obj;
      });
      return out;
    },
    verifier: async (spec, receipt, input) => {
      const text = String(input);
      const rows = text.split('\n').map((line) => line.split(',').map((c) => c.trim()));
      const headers = rows[0];
      const out = rows.slice(1).filter((r) => r.length === headers.length).map((row) => {
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => { obj[h] = row[i]; });
        return obj;
      });
      return verifyExecutionReceipt(receipt, spec.specHash, [spec.params, input, out], out);
    },
  });

  // Job 2: merkle-root — compute a Merkle root from a list of strings
  registry.register({
    jobType: 'merkle-root',
    handler: async (params, input) => {
      const items = Array.isArray(input) ? input.map(String) : [String(input)];
      return computeMerkleRoot(items);
    },
    verifier: async (spec, receipt, input) => {
      const items = Array.isArray(input) ? input.map(String) : [String(input)];
      const out = computeMerkleRoot(items);
      return verifyExecutionReceipt(receipt, spec.specHash, [spec.params, input, out], out);
    },
  });

  // Job 3: hash-preimage — find nonce such that SHA256(payload + nonce) < difficulty target
  registry.register({
    jobType: 'hash-preimage',
    handler: async (params, input) => {
      const payload = String(input);
      const difficulty = Number(params.difficulty ?? 4);
      const target = '0'.repeat(difficulty);
      let nonce = 0;
      while (true) {
        const hash = sha256(payload + nonce);
        if (hash.startsWith(target)) return { nonce, hash };
        nonce++;
        if (nonce > 10_000_000) throw new Error('hash-preimage: nonce search exhausted');
      }
    },
    verifier: async (spec, receipt, input) => {
      const payload = String(input);
      const difficulty = Number(spec.params.difficulty ?? 4);
      const target = '0'.repeat(difficulty);
      // Re-run the search to get the canonical output object, then verify the receipt.
      let nonce = 0;
      let out: { nonce: number; hash: string } | null = null;
      while (nonce <= 10_000_000) {
        const hash = sha256(payload + nonce);
        if (hash.startsWith(target)) {
          out = { nonce, hash };
          break;
        }
        nonce++;
      }
      if (!out) return false;
      return verifyExecutionReceipt(receipt, spec.specHash, [spec.params, input, out], out);
    },
  });

  return registry;
}

function computeMerkleRoot(items: string[]): string {
  if (items.length === 0) return sha256('');
  const hashes = items.map((item) => sha256(item));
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
