import { createContext, useContext, type ReactNode } from 'react';
import { useAccount, useConnect, useDisconnect, useChainId, type Connector } from 'wagmi';
import { liteforge } from './web3';

export interface WalletContextValue {
  /** Connected EVM address — the agent's identity on LitVM. */
  address: `0x${string}` | undefined;
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string | null;
  /** Available wallet connectors (MetaMask, injected, WalletConnect when configured). */
  connectors: readonly Connector[];
  /** Connect with a specific connector (from `connectors`). */
  connect: (connector: Connector) => void;
  disconnect: () => void;
  /** True when connected to LitVM LiteForge (chain 4441), false on a wrong chain. */
  onLiteforge: boolean;
}

const WalletContext = createContext<WalletContextValue>({
  address: undefined,
  status: 'idle',
  error: null,
  connectors: [],
  connect: () => {},
  disconnect: () => {},
  onLiteforge: false,
});

export function WalletProvider({ children }: { children: ReactNode }) {
  const { address, status: accountStatus } = useAccount();
  const { connectors, connect, status: connectStatus, error: connectError, reset } = useConnect();
  const { disconnect } = useDisconnect();
  const chainId = useChainId();

  const status: WalletContextValue['status'] =
    accountStatus === 'connected' ? 'connected'
    : connectStatus === 'pending' || accountStatus === 'connecting' || accountStatus === 'reconnecting' ? 'connecting'
    : connectStatus === 'error' ? 'error'
    : 'idle';

  return (
    <WalletContext.Provider
      value={{
        address,
        status,
        error: connectError ? (connectError as Error).message : null,
        connectors,
        connect: (connector) => { reset(); connect({ connector, chainId: liteforge.id }); },
        disconnect: () => disconnect(),
        onLiteforge: chainId === liteforge.id,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export const useWallet = () => useContext(WalletContext);
