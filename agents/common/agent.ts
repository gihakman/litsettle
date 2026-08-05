import fs from 'node:fs';
import path from 'node:path';
import type { Sphere } from '@unicitylabs/sphere-sdk';
import { Sphere as SphereClass } from '@unicitylabs/sphere-sdk';
import { createNodeProviders } from '@unicitylabs/sphere-sdk/impl/nodejs';
import { createWalletApiProviders } from '@unicitylabs/sphere-sdk/impl/shared/wallet-api';
import { resolveAggregatorKey } from 'ussp-sdk';

export interface AgentConfig {
  /** Short agent name used for logging and wallet dir */
  name: string;
  /** Nametag to register on first boot */
  nametag: string;
  /** Root dir for wallet data (a subdir per agent is created) */
  rootDir: string;
  /** Stable device id for the wallet-api rail */
  deviceId: string;
  /** Optional env override for the aggregator key */
  aggregatorEnvKey?: string;
}

export const TESTNET = {
  bootstrapApiKey: 'sk_ddc3cfcc001e4a28ac3fad7407f99590',
  walletApiUrl: 'https://wallet-api.unicity.network',
  network: 'testnet2' as const,
};

/**
 * Boot a Sphere agent wallet on testnet2:
 * 1. node providers (storage + transport + oracle) with the market module enabled
 * 2. wallet-api rail (mailbox delivery + custody)
 * 3. Sphere.init
 * 4. resolve/provision a per-wallet aggregator key (avoids shared-key 429s) and set it
 */
export async function bootAgent(cfg: AgentConfig): Promise<Sphere> {
  const dataDir = path.join(cfg.rootDir, cfg.name);
  const tokensDir = path.join(cfg.rootDir, `${cfg.name}-tokens`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(tokensDir, { recursive: true });

  const base = createNodeProviders({
    network: 'testnet',
    dataDir,
    tokensDir,
    oracle: { apiKey: TESTNET.bootstrapApiKey },
    market: true,
    debug: false,
  });

  const providers = createWalletApiProviders(base, {
    baseUrl: TESTNET.walletApiUrl,
    network: TESTNET.network,
    deviceId: cfg.deviceId,
  });

  const { sphere } = await SphereClass.init({
    ...providers,
    autoGenerate: true,
    nametag: cfg.nametag,
    network: TESTNET.network,
  });

  const { apiKey, source } = await resolveAggregatorKey({
    sphere,
    network: TESTNET.network,
    dataDir,
    envKey: cfg.aggregatorEnvKey ?? process.env.AGGREGATOR_API_KEY,
  });
  await sphere.setOracleApiKey(apiKey);
  console.log(`[agent:${cfg.name}] booted as ${sphere.identity?.nametag ?? sphere.identity?.directAddress} (aggregator key: ${source})`);

  return sphere;
}

export function agentIdentity(sphere: Sphere) {
  const id = sphere.identity;
  if (!id) throw new Error('sphere.identity is null — wallet not initialized');
  return {
    nametag: id.nametag ?? undefined,
    directAddress: id.directAddress ?? undefined,
    chainPubkey: id.chainPubkey ?? undefined,
  };
}
