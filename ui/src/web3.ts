// Web3 plumbing: LitVM LiteForge chain definition + wagmi config.
import { defineChain } from 'viem';
import { createConfig, http } from 'wagmi';
import { injected, walletConnect } from 'wagmi/connectors';

/** LitVM LiteForge testnet — Arbitrum Orbit (Nitro), native gas = zkLTC. */
export const liteforge = defineChain({
  id: 4441,
  name: 'LitVM LiteForge',
  nativeCurrency: { name: 'zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: {
    default: { http: ['https://liteforge.rpc.caldera.xyz/http'] },
  },
  blockExplorers: {
    default: { name: 'LiteForge Explorer', url: 'https://liteforge.explorer.caldera.xyz' },
  },
  testnet: true,
});

/** Deployed LitSettleEscrow (verified on the explorer). */
export const ESCROW_ADDRESS = '0x56a8bc33e7287c7891be0576a247fc4a2bfd7a45' as const;

const wcProjectId = import.meta.env.VITE_WC_PROJECT_ID as string | undefined;

export const wagmiConfig = createConfig({
  chains: [liteforge],
  connectors: [
    injected({ target: 'metaMask' }),
    injected(), // any injected wallet (Rabby, Brave, …)
    ...(wcProjectId ? [walletConnect({ projectId: wcProjectId })] : []),
  ],
  transports: {
    [liteforge.id]: http(),
  },
});

export function explorerTx(hash: string): string {
  return `${liteforge.blockExplorers.default.url}/tx/${hash}`;
}

export function explorerAddress(addr: string): string {
  return `${liteforge.blockExplorers.default.url}/address/${addr}`;
}
