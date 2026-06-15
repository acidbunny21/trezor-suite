/**
 * Bark wallet bootstrap for the PoC (Evolu 8.x).
 *
 * Wires the three pieces of `@secondts/bark-web`:
 *   1. a dedicated, LOCAL-ONLY Evolu instance for storage (`transports: []` — the
 *      wallet must never sync across devices; opaque blobs + CRDT LWW would
 *      corrupt wallet state),
 *   2. the wasm module (`initBark`),
 *   3. the wallet itself (`createWithStorage` / `openWithStorage`).
 *
 * The Evolu composition (createEvoluDeps + createRun + createEvolu → run →
 * getOrThrow) mirrors trezor-suite's suite-sync, so bark uses the same Evolu
 * version the rest of Suite does.
 *
 * The mnemonic is the wallet seed and is NOT stored by bark — for the PoC we
 * keep it in localStorage, which is fine for a throwaway signet wallet but must
 * never be done for real funds.
 */
import {
    AppName,
    Mnemonic,
    createAppOwner,
    createConsole,
    createConsoleFormatter,
    createEvolu,
    getOrThrow,
    mnemonicToOwnerSecret,
} from '@evolu/common';
import { createEvoluDeps, createRun } from '@evolu/web';
import {
    BarkStorageSchema,
    barkStorageIndexes,
    createBarkStorage,
    generateMnemonic,
    initBark,
    Wallet,
    type Config,
} from '@secondts/bark-web';

const MNEMONIC_KEY = 'bark-poc.mnemonic';

/**
 * Ark backend config. Signet, pointed at Second's hosted signet Ark server +
 * esplora. Edit here to repoint (Suite's Vite build doesn't expose VITE_* vars).
 */
export const barkConfig: Config = {
    network: 'Signet',
    serverAddress: 'https://ark.signet.2nd.dev',
    esploraAddress: 'https://esplora.signet.2nd.dev',
};

const run = createRun(
    createEvoluDeps({
        console: createConsole({
            level: 'warn',
            formatter: createConsoleFormatter()({ timestampFormat: 'absolute' }),
        }),
    }),
);

let evoluPromise: ReturnType<typeof openEvolu> | undefined;

// Dedicated, local-only Evolu instance — no transport, so the wallet never
// syncs. The owner is derived from the bark mnemonic (both are 12-word BIP39),
// so the Evolu DB is stable across reloads and tied to the wallet seed. 8.x
// reads appOwner.id to derive the instance name, so it must be provided.
const openEvolu = (mnemonic: string) => {
    const appOwner = createAppOwner(mnemonicToOwnerSecret(getOrThrow(Mnemonic.from(mnemonic))));

    return run(
        createEvolu(BarkStorageSchema, {
            appName: AppName.orThrow('bark-poc'),
            appOwner,
            transports: [],
            indexes: barkStorageIndexes,
        }),
    ).then(getOrThrow);
};

const getEvolu = (mnemonic: string) => {
    if (!evoluPromise) evoluPromise = openEvolu(mnemonic);

    return evoluPromise;
};

/** Read the stored mnemonic without touching wasm (safe before initBark). */
export const peekMnemonic = (): string | null => localStorage.getItem(MNEMONIC_KEY);

/**
 * Read or generate the mnemonic. Calls the wasm `generateMnemonic`, so it must
 * only run AFTER `initBark()` — i.e. from within `getWallet`, never at render.
 */
export const getOrCreateMnemonic = (): string => {
    let mnemonic = localStorage.getItem(MNEMONIC_KEY);
    if (!mnemonic) {
        mnemonic = generateMnemonic();
        localStorage.setItem(MNEMONIC_KEY, mnemonic);
    }

    return mnemonic;
};

export const restoreMnemonic = (mnemonic: string): void => {
    localStorage.setItem(MNEMONIC_KEY, mnemonic.trim());
    walletPromise = undefined; // force re-open on next getWallet()
};

let walletPromise: Promise<Wallet> | undefined;

/**
 * Lazily initialise the wasm module + Evolu and open (or create on first run)
 * the wallet. Memoised so the wallet is a singleton — bark assumes a single writer.
 */
export const getWallet = (): Promise<Wallet> => {
    if (!walletPromise) {
        walletPromise = (async () => {
            await initBark();
            const mnemonic = getOrCreateMnemonic();
            const storage = createBarkStorage(await getEvolu(mnemonic));
            try {
                return await Wallet.openWithStorage({ mnemonic, config: barkConfig }, storage);
            } catch {
                // No wallet yet (or it failed to open) — create one on first run.
                return await Wallet.createWithStorage(
                    { mnemonic, config: barkConfig, forceRescan: false },
                    storage,
                );
            }
        })();
    }

    return walletPromise;
};
