// Browser-side agent deployment. Creates a real LitVM LiteForge testnet wallet
// entirely client-side (IndexedDB storage, Nostr transport, aggregator
// oracle), registers a nametag on-chain, and provisions a per-agent
// aggregator key. Private keys never leave the user's browser — each agent
// gets its own IndexedDB namespace so one browser can host many agents.

import { Sphere, getPublicKey, signMessage, NETWORKS, type InitProgressStep } from '@unicitylabs/sphere-sdk';
import { createBrowserProviders } from '@unicitylabs/sphere-sdk/impl/browser';

/** Testnet bootstrap key — same one the daemons start from before
 *  provisioning their per-wallet key (see agents/common/agent.ts). */
const BOOTSTRAP_API_KEY = 'sk_ddc3cfcc001e4a28ac3fad7407f99590';
const NETWORK = 'testnet2';

/** Progress reported during deploy: the SDK's init steps plus our own
 *  post-init stages (aggregator key provisioning). */
export interface DeployProgress {
  step: InitProgressStep | 'provisioning_key';
  message: string;
}
export type DeployProgressCallback = (p: DeployProgress) => void;

export interface DeployedAgent {
  nametag: string;
  chainPubkey?: string;
  directAddress?: string;
  aggregatorApiKey?: string;
  deployedAt: number;
}

const REGISTRY_KEY = 'ussp-my-agents';
export const NAMETAG_RE = /^[a-z0-9_-]{3,20}$/;

export function loadMyAgents(): DeployedAgent[] {
  try {
    const list = JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? '[]');
    if (Array.isArray(list)) return list.filter((a) => a?.nametag);
  } catch { /* corrupted — fall through */ }
  return [];
}

function saveMyAgent(agent: DeployedAgent) {
  const list = loadMyAgents().filter((a) => a.nametag !== agent.nametag);
  list.unshift(agent);
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(list.slice(0, 20)));
}

/** Per-wallet aggregator key provisioning (browser port of
 *  ussp-sdk/src/aggregator-key.ts — two fetches + a local signature).
 *  Returns undefined on any failure; the bootstrap key remains as fallback
 *  and the deploy still succeeds. */
async function provisionAggregatorKey(sphere: Sphere): Promise<string | undefined> {
  try {
    const base = (NETWORKS as Record<string, { aggregatorUrl: string } | undefined>)[NETWORK]?.aggregatorUrl;
    if (!base) return undefined;
    const { privateKey } = sphere.deriveAddress(0);
    const pubkey = getPublicKey(privateKey);

    const challengeRes = await fetch(`${base}/auth/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pubkey }),
    });
    if (!challengeRes.ok) return undefined;
    const { nonce, challenge } = await challengeRes.json() as { nonce: string; challenge: string };

    // light version of ussp-sdk verifySgwChallenge
    const prefix = 'unicity:sgw:auth:v1\n';
    if (!challenge.startsWith(prefix)) return undefined;
    const body = JSON.parse(challenge.slice(prefix.length)) as { network?: string; pubkey?: string; nonce?: string };
    if (body.network !== NETWORK || body.pubkey !== pubkey || body.nonce !== nonce) return undefined;

    const signature = signMessage(privateKey, challenge);
    const verifyRes = await fetch(`${base}/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce, signature }),
    });
    if (!verifyRes.ok) return undefined;
    const result = await verifyRes.json() as { apiKey?: string };
    return result.apiKey;
  } catch {
    return undefined;
  }
}

/** Re-open an agent wallet previously deployed from this browser. */
async function openAgentSphere(nametag: string, onProgress?: DeployProgressCallback): Promise<Sphere> {
  const providers = createBrowserProviders({
    network: 'testnet',
    oracle: { apiKey: BOOTSTRAP_API_KEY },
    storage: { prefix: `ussp_${nametag}_`, dbName: `ussp-agent-${nametag}` },
  });
  const { sphere } = await Sphere.init({
    ...providers,
    autoGenerate: true,
    nametag,
    network: NETWORK,
    onProgress: (p) => onProgress?.({ step: p.step, message: p.message }),
  });
  return sphere;
}

/**
 * Deploy a new agent on-chain: create wallet → register nametag → provision
 * aggregator key → record identity locally. Throws with a user-readable
 * message on failure (e.g. nametag already taken). `onProgress` receives the
 * SDK's real init steps so the UI can show honest staged feedback.
 */
export async function deployAgent(nametag: string, onProgress?: DeployProgressCallback): Promise<DeployedAgent> {
  if (!NAMETAG_RE.test(nametag)) {
    throw new Error('Nametag must be 3–20 chars: lowercase letters, digits, underscores, hyphens.');
  }
  if (loadMyAgents().some((a) => a.nametag === nametag)) {
    throw new Error(`You already deployed @${nametag} from this browser.`);
  }

  let sphere: Sphere;
  try {
    sphere = await openAgentSphere(nametag, onProgress);
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (/nametag|taken|exists|conflict/i.test(msg)) {
      throw new Error(`@${nametag} is already taken — pick another name.`);
    }
    throw new Error(`Deploy failed: ${msg}`);
  }

  onProgress?.({ step: 'provisioning_key', message: 'Provisioning the agent’s aggregator key' });
  const apiKey = await provisionAggregatorKey(sphere);
  if (apiKey) {
    try { await sphere.setOracleApiKey(apiKey); } catch { /* bootstrap key still works */ }
  }

  const id = sphere.identity;
  const agent: DeployedAgent = {
    nametag: id?.nametag ?? nametag,
    chainPubkey: id?.chainPubkey ?? undefined,
    directAddress: id?.directAddress ?? undefined,
    aggregatorApiKey: apiKey,
    deployedAt: Date.now(),
  };
  saveMyAgent(agent);
  return agent;
}

/** Export a deployed agent's wallet as a downloadable JSON backup
 *  (includes the mnemonic — anyone holding it owns the agent). */
export async function exportAgentBackup(nametag: string): Promise<string> {
  const sphere = await openAgentSphere(nametag);
  return JSON.stringify(sphere.exportToJSON(), null, 2);
}
