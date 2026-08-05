import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import { autoConnect } from '@unicitylabs/sphere-sdk/connect/browser';
import { SPHERE_NETWORKS, PERMISSION_SCOPES, type PermissionScope } from '@unicitylabs/sphere-sdk/connect';

export interface Identity {
  nametag?: string;
  directAddress?: string;
  chainPubkey?: string;
}

export interface WalletContextValue {
  client: any | null;
  identity: Identity | null;
  permissions: readonly PermissionScope[];
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string | null;
  /** Request a Sphere Connect session. The first call shows the wallet UI;
   *  once approved the session is kept in this context and survives page
   *  navigation. */
  connect: (permissions: PermissionScope[]) => Promise<void>;
}

const WalletContext = createContext<WalletContextValue>({
  client: null,
  identity: null,
  permissions: [],
  status: 'idle',
  error: null,
  connect: async () => {},
});

export function WalletProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<any | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [permissions, setPermissions] = useState<readonly PermissionScope[]>([]);
  const [status, setStatus] = useState<WalletContextValue['status']>('idle');
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async (permissions: PermissionScope[]) => {
    setStatus('connecting');
    setError(null);
    try {
      const { client } = await autoConnect({
        dapp: { name: 'LitSettle', url: window.location.origin },
        network: SPHERE_NETWORKS.testnet2,
        permissions,
        walletUrl: 'https://sphere.unicity.network',
        silent: false,
      });
      const id = (await client.query('sphere_getIdentity')) as Identity;
      setClient(client);
      setIdentity(id);
      setPermissions((client.permissions ?? permissions) as readonly PermissionScope[]);
      setStatus('connected');
      console.log('[wallet] connected:', id.nametag, 'permissions:', client.permissions ?? permissions);
    } catch (e: any) {
      console.error('[wallet] connect failed:', e);
      setError(e?.message ?? String(e));
      setStatus('error');
    }
  }, []);

  return (
    <WalletContext.Provider value={{ client, identity, permissions, status, error, connect }}>
      {children}
    </WalletContext.Provider>
  );
}

export const useWallet = () => useContext(WalletContext);
