// The SDK ships runtime code for impl/browser but no type declarations
// (package.json exports map has no "types" for this subpath). Loose typing
// is fine here — the returned providers are spread straight into Sphere.init.
declare module '@unicitylabs/sphere-sdk/impl/browser' {
  export interface BrowserProvidersConfig {
    network: string;
    debug?: boolean;
    oracle?: { apiKey?: string; url?: string; timeout?: number };
    storage?: { prefix?: string; dbName?: string; debug?: boolean };
    transport?: { relays?: string[]; debug?: boolean };
    market?: boolean | { apiUrl?: string };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function createBrowserProviders(config: BrowserProvidersConfig): any;
}
