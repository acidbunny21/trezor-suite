# Bark-in-Trezor-Suite PoC — full tutorial

End-to-end guide to building and running the bark (Ark) wallet PoC inside Trezor
Suite, starting from the four upstream repos. By the end you'll have Suite
running at `localhost:8000` with a **Bark** app in the sidebar, talking to a
signet Ark server, able to receive and send.

> ⚠️ **Proof of concept, signet only.** The wallet seed is a software mnemonic
> stored in `localStorage`; the Trezor device is **not** used to hold keys.
> Never use mainnet funds.

---

## 1. The pieces

Four repos, each a layer:

| Repo | Branch | Role |
|------|--------|------|
| `bark` | `evolu-bark-persister` | The wallet lib. Defines the pluggable `StorageAdaptor` contract. Branch only adds a `test-util` feature (needed for bark-ffi's contract test, **not** to run the PoC). |
| `bark-ffi` | `evolu-js-storage` | FFI crate. Adds `JsStorageAdaptor` (forwards bark's storage to a JS object) and `Wallet.createWithStorage`/`openWithStorage` wasm constructors. |
| `bark-ffi-bindings` | `evolu-web-bindings` | Distribution repo. Adds a `web/` target = the npm package **`@secondts/bark-web`**: a wasm-bindgen wrapper over `bark-ffi` plus the Evolu-backed `BarkStorage` implementation. |
| `trezor-suite` | `bark-poc` | The integration: `@suite/bark-poc` package, the `/bark` route + view, sidebar entry, and Vite config. |

Data flows: **Suite UI → bark-web (wasm wallet) → JsStorageAdaptor → BarkStorage (TS) → Evolu (local SQLite)**, and the wallet talks to an **Ark server** over gRPC-web.

> **Note — branches are currently local/unpushed.** Push each branch to its
> remote first, or run from existing local checkouts. The commands below assume
> the branches exist on the remotes; adjust if you're using local clones.

---

## 2. Prerequisites

- **git**, **Docker** (for the device emulator).
- **Node ≥ 20** and **Yarn 4** (Suite's package manager; `corepack enable`).
- **Rust** with the `wasm32-unknown-unknown` target and **`wasm-pack`**.
  - Easiest: the bark repos ship nix flakes — `nix develop` provides the toolchain.
  - Otherwise: `rustup target add wasm32-unknown-unknown && cargo install wasm-pack`.

---

## 3. Lay out the repos as siblings

The build links repos by **relative path**, so they must share one parent
directory and keep these exact names:

```sh
mkdir bark-poc-demo && cd bark-poc-demo

git clone https://gitlab.com/ark-bitcoin/bark.git              bark
git clone https://gitlab.com/ark-bitcoin/bark-ffi.git          bark-ffi
git clone https://gitlab.com/ark-bitcoin/bark-ffi-bindings.git bark-ffi-bindings
git clone https://github.com/trezor/trezor-suite.git           trezor-suite
```

Resulting layout:

```
bark-poc-demo/
├─ bark/
├─ bark-ffi/
├─ bark-ffi-bindings/
└─ trezor-suite/
```

Check out the PoC branches:

```sh
git -C bark              switch evolu-bark-persister
git -C bark-ffi          switch evolu-js-storage
git -C bark-ffi-bindings switch evolu-web-bindings
git -C trezor-suite      switch bark-poc
```

> `bark` is otherwise pulled from a published git rev (`bark-0.2.3`) by
> `bark-ffi`, so you don't strictly need the `bark` checkout just to run the PoC.
> You only need it for bark-ffi's contract test (§9). `bark-ffi`'s branch also
> carries a **dev-only `[patch]`** pointing at `../bark` (the sibling clone
> above) — it's ignored when bark-ffi is built as a dependency (which is what the
> web build does), so it doesn't affect the PoC.

---

## 4. Build `@secondts/bark-web` (the wasm package)

This compiles `bark-ffi-bindings/web/rust` (which pulls in `bark-ffi` and `bark`)
to wasm, then the Evolu TS to `lib/`. Needs the Rust/wasm toolchain.

```sh
cd bark-ffi-bindings/web
# (enter the nix dev shell here if you use nix: `nix develop ..`)
npm install
npm run build        # wasm-pack build + tsc → produces web/pkg and web/lib
```

First run is slow (~minutes) — it builds the whole bark dependency graph for wasm.

---

## 5. Install and run Trezor Suite

```sh
cd ../../trezor-suite

# Install (resolves @suite/bark-poc, @evolu/*, and the `link:` to bark-web)
yarn

# Generate Suite's build-time assets (guide index + message-system config).
# Required once — without it the app fails to load with missing-file errors.
yarn build:essential

# Start the web dev server (Vite path; handles the wasm + Evolu OPFS worker)
yarn workspace @trezor/suite-web dev:vite
```

Open <http://localhost:8000>.

---

## 6. Connect a device emulator

Suite's shell needs a "device" to get past onboarding (bark itself never uses
it). Use Trezor's emulator harness:

```sh
# in a separate terminal, anywhere
git clone https://github.com/trezor/trezor-user-env.git
cd trezor-user-env && ./run.sh      # Docker: emulator + Trezor Bridge + controller UI
```

1. Open the controller (default <http://localhost:9001>) → **Start emulator** →
   **Setup device** (apply firmware, create a wallet).
2. Back in Suite, the emulator connects via the bridge. You'll see a
   **"Your device may have been compromised"** firmware-hash warning — expected
   for emulator firmware. Click **Dismiss**.

---

## 7. Use the wallet

1. Click **Bark** in the Suite sidebar (`/bark`). On first load it generates a
   software mnemonic (shown at the bottom — PoC only) and opens the wallet
   against the signet Ark server.
2. **Receive** → either share the **Ark address**, or generate a **Lightning
   invoice** and pay it from another wallet. The modal flips to a confirmation
   when the payment lands.
3. **Send** → choose **Ark address** (arkoor) or **Lightning** (paste an
   invoice), enter the amount, Send.
4. The balance and history update automatically via wallet notifications.

The Ark backend is configured in `suite/bark-poc/src/bark.ts` (`barkConfig`),
defaulting to `ark.signet.2nd.dev` / `esplora.signet.2nd.dev`. Edit there to
repoint (Suite's Vite build doesn't expose `VITE_*` env vars).

---

## 8. How the wiring works (reference)

- `@secondts/bark-web` = `web/rust` (a `bark-ffi-web` cdylib that re-exports
  bark-ffi's wasm-bindgen surface) + `web/src/evolu-bark-storage.ts` (the Evolu
  `BarkStorage`). A hand-written root barrel combines the wasm `pkg/` with the
  compiled `lib/`.
- Suite consumes it via `link:../../../bark-ffi-bindings/web` in
  `suite/bark-poc/package.json`.
- Route `bark-index` (`/bark`) in `suite/router-config`; lazy view registered in
  `packages/suite-web/src/support/webComponents.ts` →
  `packages/suite/src/views/bark/`; sidebar entry in `SuiteLayout/Sidebar`.
- `suite/bark-poc/src/bark.ts` creates a dedicated, **local-only** Evolu instance
  (`transports: []`, owner derived from the mnemonic) and opens/creates the wallet.
- `packages/suite-build/vite.config.mts` excludes `@secondts/bark-web` and the
  `@evolu/*` packages from `optimizeDeps` (so Evolu's SQLite worker loads) and
  allows serving the linked sibling package.

---

## 9. Optional — verify the storage adaptor (bark-ffi contract test)

`bark-ffi` ships a wasm test that runs bark's `StorageAdaptor` contract suite
against the JS shim. It needs `bark`'s `test-util` feature (hence the dev
`[patch]`) and a headless browser:

```sh
cd bark-ffi
# the dev [patch] in Cargo.toml already points at ../bark (the sibling clone),
# so with the §3 layout this resolves as-is
wasm-pack test --headless --firefox -- --no-default-features --features wasm-web,contract-test
```

---

## 10. Troubleshooting

- **`Could not load …/guide/index.json` or `…/config.v1`** — run
  `yarn build:essential`.
- **Bark page hangs** (storage query never resolves) — Evolu's worker wasn't
  served. The fix (excluding `@evolu/*` from Vite `optimizeDeps`) is in the
  branch; if it recurs after config changes: `rm -rf node_modules/.vite` and
  restart `dev:vite`.
- **bark-web changes don't show up** — rebuild it
  (`cd bark-ffi-bindings/web && npm run build`) and hard-reload (Cmd+Shift+R);
  the `link:` serves its built `lib/`/`pkg/`.
- **Wallet init hangs at "opening wallet"** with no `2nd.dev` network request —
  the Ark endpoint isn't reachable from the browser (CORS / not gRPC-web). Check
  the Network tab and the `barkConfig` URLs.
- **`@evolu` resolution errors on `yarn`** — Evolu packages are versioned
  independently; the branch pins `@evolu/common@8.0.0-next.5` + `@evolu/web@3.0.0-next.1`
  to match the rest of Suite.

---

## 11. Caveats

- **PoC only / single writer.** Software mnemonic in `localStorage`; the Evolu
  store is local-only (`transports: []`) and must not sync — use one tab.
- **The `link:` is local-only** (relative path in the lockfile). For CI/portable
  builds, publish or vendor `@secondts/bark-web` instead.
- **No device signing.** Ark needs a hot key, so the Trezor isn't involved in
  bark operations; it only gates entry to Suite's shell.
