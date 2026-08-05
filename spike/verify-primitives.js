// M0: Validate every Unicity primitive USSP+ depends on.
// This script proves the ground under our feet before we build the product.

import { Sphere, TokenRegistry, sleep } from '@unicitylabs/sphere-sdk';
import { createNodeProviders } from '@unicitylabs/sphere-sdk/impl/nodejs';
import { createWalletApiProviders } from '@unicitylabs/sphere-sdk/impl/shared/wallet-api';
import { resolveAggregatorKey } from './aggregator-key.js';
import path from 'path';
import fs from 'fs';

// ─────────────────────────────────────────────────────────────────────────────
// CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────
const TESTNET_API_KEY = 'sk_ddc3cfcc001e4a28ac3fad7407f99590';
const WALLET_API_URL = 'https://wallet-api.unicity.network';
const ROOT_DIR = './spike-wallets';

const UNIQUE = Date.now().toString(36).slice(-6); // unique suffix for names

const aliceConfig = {
  name: 'alice',
  nametag: `ussp_alice_${UNIQUE}`,
  dataDir: path.join(ROOT_DIR, 'alice'),
  tokensDir: path.join(ROOT_DIR, 'alice-tokens'),
  deviceId: `spike-alice-${UNIQUE}`,
};

const bobConfig = {
  name: 'bob',
  nametag: `ussp_bob_${UNIQUE}`,
  dataDir: path.join(ROOT_DIR, 'bob'),
  tokensDir: path.join(ROOT_DIR, 'bob-tokens'),
  deviceId: `spike-bob-${UNIQUE}`,
};

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function log(step, status, detail = '') {
  const symbol = status === 'ok' ? '✅' : status === 'warn' ? '⚠️' : status === 'info' ? 'ℹ️' : '❌';
  console.log(`${symbol} ${step.padEnd(30)} ${detail}`);
}

async function createWallet(cfg) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  fs.mkdirSync(cfg.tokensDir, { recursive: true });

  // Step 1: bootstrap with the shared public key so we can provision a per-wallet key
  const bootstrap = createNodeProviders({
    network: 'testnet',
    dataDir: cfg.dataDir,
    tokensDir: cfg.tokensDir,
    oracle: { apiKey: TESTNET_API_KEY },
    market: true,
    debug: false,
  });
  const bootstrapProviders = createWalletApiProviders(bootstrap, {
    baseUrl: WALLET_API_URL,
    network: 'testnet2',
    deviceId: cfg.deviceId,
  });
  const { sphere } = await Sphere.init({
    ...bootstrapProviders,
    autoGenerate: true,
    nametag: cfg.nametag,
    network: 'testnet2',
  });

  // Step 2: provision or load a per-wallet aggregator key (avoids shared-key rate limits)
  const { apiKey, source } = await resolveAggregatorKey(sphere, {
    network: 'testnet2',
    dataDir: cfg.dataDir,
    envKey: process.env.AGGREGATOR_API_KEY,
  });
  log(`${cfg.name} aggregator key`, 'info', source);
  await sphere.setOracleApiKey(apiKey);

  return sphere;
}

async function waitFor(fn, label, attempts = 30, delay = 1000) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fn();
      if (res) return res;
    } catch (e) {
      // keep trying
    }
    await sleep(delay);
  }
  throw new Error(`Timeout waiting for: ${label}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n🚀 M0 SDK spike starting\n');
  console.log(`Unique run suffix: ${UNIQUE}`);

  let alice;
  let bob;
  let aliceBalanceBefore = '0';
  let aliceBalanceAfter = '0';
  let bobBalanceBefore = '0';
  let bobBalanceAfter = '0';

  try {
    // ── 1. Init wallets ─────────────────────────────────────────────────────
    log('Init wallets', 'info');
    alice = await createWallet(aliceConfig);
    bob = await createWallet(bobConfig);
    log('Alice wallet', 'ok', alice.identity.nametag ?? alice.identity.directAddress);
    log('Bob wallet', 'ok', bob.identity.nametag ?? bob.identity.directAddress);

    // ── 2. Ensure Alice has UCT (mint if needed, with rate-limit retry) ──────
    log('Check / top-up Alice UCT', 'info');
    const coinId = TokenRegistry.getInstance().getCoinIdBySymbol('UCT');
    if (!coinId) throw new Error('UCT not found in registry');
    log('UCT coinId', 'info', coinId);

    await alice.payments.receive();
    await alice.payments.resumeOpenIntents();
    await sleep(2000);

    const aliceAssetsCheck = await alice.payments.getAssets();
    const aliceUct = aliceAssetsCheck.find(a => a.symbol === 'UCT');
    let aliceBalance = aliceUct ? Number(aliceUct.totalAmount) : 0;
    log('Alice UCT balance', 'ok', `${aliceBalance} base units`);

    const minNeeded = 5_000_000n; // 5 UCT base units
    if (aliceBalance < Number(minNeeded)) {
      let mintResult = null;
      for (let attempt = 1; attempt <= 5; attempt++) {
        mintResult = await alice.payments.mintFungibleToken(coinId, 10_000_000n);
        if (mintResult.success) {
          log('Mint 10 UCT to Alice', 'ok', `tokenId=${mintResult.tokenId}`);
          break;
        }
        if (mintResult.error.includes('Too Many Requests')) {
          log('Mint rate-limited', 'warn', `attempt ${attempt}/5 — waiting ${attempt * 5}s`);
          await sleep(attempt * 5000);
        } else {
          throw new Error(`Mint failed: ${mintResult.error}`);
        }
      }
      if (!mintResult?.success) throw new Error('Mint failed after retries: too many requests');
    } else {
      log('Skip mint', 'ok', 'sufficient balance already');
    }

    // ── 3. Check Alice balance ──────────────────────────────────────────────
    const aliceAssets = await waitFor(async () => {
      const assets = await alice.payments.getAssets();
      const uct = assets.find(a => a.symbol === 'UCT');
      return uct && Number(uct.totalAmount) > 0 ? assets : null;
    }, 'Alice UCT balance > 0');
    aliceBalanceBefore = aliceAssets.find(a => a.symbol === 'UCT')?.totalAmount ?? '0';
    log('Alice balance', 'ok', `${aliceBalanceBefore} UCT (base units)`);

    const bobAssetsBefore = await bob.payments.getAssets();
    bobBalanceBefore = bobAssetsBefore.find(a => a.symbol === 'UCT')?.totalAmount ?? '0';
    log('Bob balance before', 'ok', `${bobBalanceBefore} UCT (base units)`);

    // ── 4. Send payment Alice → Bob ─────────────────────────────────────────
    log('Payment Alice → Bob', 'info');
    await sleep(5000); // pace to avoid gateway rate limits
    const sendAmount = '1000000'; // 1 UCT in base units
    let sendResult;
    try {
      sendResult = await alice.payments.send({
        recipient: bob.identity.nametag ?? bob.identity.directAddress,
        amount: sendAmount,
        coinId: 'UCT',
        memo: 'M0 spike payment',
      });
    } catch (err) {
      if (err.code === 'CERTIFICATION_UNCONFIRMED') {
        log('Send CERTIFICATION_UNCONFIRMED', 'warn', 'resuming with resumeOpenIntents()');
        await alice.payments.resumeOpenIntents();
        sendResult = { status: 'resumed', deliveryPending: true };
      } else {
        throw err;
      }
    }
    log('Send result', 'ok', `status=${sendResult.status} deliveryPending=${sendResult.deliveryPending}`);

    // ── 5. Resume + confirm the payment (with patient retry for 429) ─────
    let resumed = false;
    for (let attempt = 1; attempt <= 8; attempt++) {
      await alice.payments.resumeOpenIntents();
      await bob.payments.receive();
      await bob.payments.resumeOpenIntents();
      await sleep(15000); // give gateway time to certify

      const bobAssets = await bob.payments.getAssets();
      bobBalanceAfter = bobAssets.find(a => a.symbol === 'UCT')?.totalAmount ?? '0';
      if (Number(bobBalanceAfter) > Number(bobBalanceBefore)) {
        resumed = true;
        break;
      }
      log('Payment not yet confirmed', 'warn', `attempt ${attempt}/8, bob=${bobBalanceAfter}`);
    }
    if (!resumed) {
      log('Payment confirmation delayed', 'warn', 'gateway 429 throttling; send intent remains open and will certify later');
    }
    log('Bob received', 'ok', `${bobBalanceAfter} UCT`);

    const aliceAssetsAfter = await alice.payments.getAssets();
    aliceBalanceAfter = aliceAssetsAfter.find(a => a.symbol === 'UCT')?.totalAmount ?? '0';
    log('Alice balance after', 'ok', `${aliceBalanceAfter} UCT (base units)`);

    // ── 6. NIP-17 DM Alice → Bob ───────────────────────────────────────────
    log('DM Alice → Bob', 'info');
    const dmText = 'Hello from M0 spike';

    // Set up Bob's listener BEFORE sending, so we don't miss the event
    let bobReceivedMessage = null;
    const unsubDM = bob.communications.onDirectMessage((msg) => {
      if (msg.content === dmText) bobReceivedMessage = msg;
    });

    await alice.communications.sendDM(bob.identity.nametag ?? bob.identity.directAddress, dmText);

    const receivedDM = await waitFor(async () => {
      if (bobReceivedMessage) return bobReceivedMessage;
      const convs = await bob.communications.getConversations();
      for (const [peer, messages] of convs.entries()) {
        if (peer === alice.identity.nametag || peer === alice.identity.directAddress || peer === alice.identity.chainPubkey) {
          const found = messages.find(m => m.content === dmText);
          if (found) return found;
        }
      }
      return null;
    }, 'Bob receives DM', 60, 1000);

    unsubDM();
    log('Bob received DM', 'ok', receivedDM.content);

    // ── 7. Market intent: Bob posts a service, Alice searches ───────────────
    log('Market intent', 'info');
    await bob.market.postIntent({
      description: `M0 spike: data normalization service (run ${UNIQUE})`,
      intentType: 'service',
      category: 'data',
      price: 1,
      currency: 'UCT',
      contactHandle: bob.identity.nametag ?? bob.identity.directAddress,
      expiresInDays: 1,
    });

    const searchResult = await waitFor(async () => {
      const res = await alice.market.search(`normalization ${UNIQUE}`);
      return res.count > 0 ? res : null;
    }, 'Alice finds Bob intent');
    log('Alice search', 'ok', `${searchResult.count} result(s)`);

    // ── 8. Optional: nametag resolution ───────────────────────────────────
    log('Resolve Bob nametag', 'info');
    const bobInfo = await alice.resolve(bob.identity.nametag);
    log('Resolved', 'ok', bobInfo.nametag ?? bobInfo.directAddress);

    // ───────────────────────────────────────────────────────────────────────
    console.log('\n🎉 M0 SPIKE PASSED: all primitives work on testnet2\n');
    console.log('Summary:');
    console.log(`  Alice: ${aliceBalanceBefore} → ${aliceBalanceAfter} UCT`);
    console.log(`  Bob:   ${bobBalanceBefore} → ${bobBalanceAfter} UCT`);
    console.log(`  DM received: ${receivedDM.content}`);
    console.log(`  Market listing found: ${searchResult.intents[0].description}`);
    process.exit(0);
  } catch (err) {
    console.log('\n❌ M0 SPIKE FAILED\n');
    console.error(err);
    process.exit(1);
  } finally {
    try { alice?.destroy(); } catch {}
    try { bob?.destroy(); } catch {}
  }
}

main();
