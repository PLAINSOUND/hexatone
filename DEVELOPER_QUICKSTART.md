# Hexatone Developer Quickstart

Updated: 2026-08-04

For state ownership and musical/runtime transitions, start with the
[App Context and Transition Map](./docs/app-context.md). When changing a
transition, update its boundary contract there and add an action-sequence
regression test. Setup commands below are separate from that architectural map.

## Source layout

Start with the sidebar tab that owns the control. Its view and tests live in
`src/hexatone_tab`, `src/sequencer_tab`, `src/sounds_tab`, `src/midi_tab`,
`src/bind_tab`, `src/calc_tab` or `src/manual`. The sequencer groups transport,
editing and library code separately. Sound engines live in `src/shared/audio`.
Binding capture and dispatch live in `src/shared/input` so they can operate
while the BIND tab is closed. `src/app.jsx` connects these features to the canvas
and owns workspace navigation.

## Requirements

- Node.js 24
- Yarn

This repo is configured for:

- `node@24`
- `yarn@4.14.1`
- Yarn's `node-modules` linker (there is no npm or PnP install path)

Tooling note:

- `vite` is a repo-local dev dependency
- do not install `vite` globally for normal repo work
- if commands like `yarn start`, `yarn start:https`, or config imports fail with
  missing `vite`, run `yarn install` in the repo first
- on Windows, if `yarn` is not available as a global shim, use `corepack yarn ...`
- if dependencies are missing or stale, rerun `corepack yarn install --immutable`
- on Windows, open the workspace with the same path casing every time
  (for example `D:\hexatone`, not `d:\hexatone`) so editor and build-tool
  caches do not resolve the repo as two different workspaces

## Clone

```sh
git clone git@github.com:PLAINSOUND/hexatone.git
cd hexatone
```

## Install

```sh
nvm use || nvm install
yarn install
```

Windows fallback:

```sh
corepack yarn install --immutable
```

## Run the app locally

```sh
yarn start
```

This starts the Vite dev server (localhost:5173).

## Run the app locally over HTTPS

Hexatone can also run the Vite dev server over HTTPS.

Expected local cert paths by default:

- `.cert/localhost.pem`
- `.cert/localhost-key.pem`

One straightforward way to create certs on macOS is `mkcert`:

```sh
mkcert -install
mkdir -p .cert
mkcert -key-file .cert/localhost-key.pem -cert-file .cert/localhost.pem localhost 127.0.0.1 ::1
```

Then start the dev server with:

```sh
yarn start:https
```

You can also point Vite at different cert files with:

- `VITE_DEV_SSL_KEY`
- `VITE_DEV_SSL_CERT`

## Run tests

```sh
yarn test
```

Windows fallback:

```sh
corepack yarn test
```

For watch mode:

```sh
yarn test:watch
```

## Lint

```sh
yarn lint
```

To auto-fix what ESLint can fix:

```sh
yarn lint:fix
```

## Build

```sh
yarn build
```

This runs the production Vite build and then generates the service worker.

Built-in tuning records are maintained as JSON in
`src/hexatone_tab/preset-tunings/`. The preset index discovers these files through
Vite's import glob; there is no separate preset-tuning generation command.

## Preview the production build

```sh
yarn preview
```

## OSC bridge for SuperCollider power users

Hexatone includes an OSC -> SuperCollider path that expects a local WebSocket -> OSC bridge.

Run it with:

```sh
yarn osc-bridge
```

This is intended for local development and custom SuperCollider setups. It is not required for ordinary browser use.

## Typical development loop

```sh
nvm use
yarn install
yarn start
```

In another terminal:

```sh
yarn test
```

Before finishing work:

```sh
yarn lint
yarn build
```

The Vite development server now binds to `127.0.0.1` by default. For deliberate LAN/phone testing, use `yarn start --host 0.0.0.0` (or set `VITE_DEV_HOST`); expose it only on a trusted network. The OSC bridge requires pairing; see `osc-bridge/README.md`.
