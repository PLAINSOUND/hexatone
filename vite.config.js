/**
 * Vite/Preact build, dev-server and Vitest configuration.
 * Registers main, standalone retune and manual HTML entries, worker bundling,
 * base-path/version injection and test asset mocks. Prefresh is opt-in so normal
 * long-running development sessions use reloads rather than retained HMR state.
 */

import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import svgr from 'vite-plugin-svgr';
import path from 'path';
import fs from 'fs';
import process from 'process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'url';
import { execFileSync } from 'node:child_process';
import packageJson from './package.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Imported, not read from disk, so the dev server restarts (and the HEXATONE
// tab shows the new version) whenever package.json changes.
const appVersion = packageJson.version || '0.0.0';
let buildRevision = process.env.GITHUB_SHA || null;
let buildTrackedChanges = null;
try { buildTrackedChanges = !!execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: __dirname, encoding: 'utf8' }).trim(); }
catch { /* Unknown for source archives. */ }
if (!buildRevision) {
  try { buildRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); }
  catch { /* Source archives may not contain Git metadata. */ }
}

const devHttpsEnabled = process.env.VITE_DEV_HTTPS === 'true';
const devHttpsKeyPath = process.env.VITE_DEV_SSL_KEY || path.resolve(__dirname, '.cert/localhost-key.pem');
const devHttpsCertPath = process.env.VITE_DEV_SSL_CERT || path.resolve(__dirname, '.cert/localhost.pem');

function resolveDevHttpsConfig() {
  if (!devHttpsEnabled) return false;

  if (!fs.existsSync(devHttpsKeyPath) || !fs.existsSync(devHttpsCertPath)) {
    throw new Error(
      [
        'HTTPS dev server requested, but certificate files were not found.',
        `Expected key: ${devHttpsKeyPath}`,
        `Expected cert: ${devHttpsCertPath}`,
        'Create local certs first, for example with mkcert, or set VITE_DEV_SSL_KEY and VITE_DEV_SSL_CERT.',
      ].join('\n'),
    );
  }

  return {
    key: fs.readFileSync(devHttpsKeyPath),
    cert: fs.readFileSync(devHttpsCertPath),
  };
}

// Names of the built-in tunings, read from their JSON files at build time, so
// the tuning menu does not pull every tuning into the main chunk.
function presetTuningIndexPlugin() {
  const id = 'virtual:preset-tuning-index';
  const resolved = '\0' + id;
  const dir = path.resolve(__dirname, 'src/hexatone_tab/preset-tunings');
  const isTuningFile = (file) => file.startsWith(dir + path.sep) && file.endsWith('.json') &&
    path.basename(file) !== 'preset-registry.json';
  return {
    name: 'preset-tuning-index',
    resolveId(source) {
      return source === id ? resolved : null;
    },
    load(loadId) {
      if (loadId !== resolved) return null;
      const entries = [];
      for (const category of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!category.isDirectory()) continue;
        const folder = path.join(dir, category.name);
        for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) {
          const full = path.join(folder, file);
          this.addWatchFile(full);
          let name = '';
          try { name = JSON.parse(fs.readFileSync(full, 'utf8'))?.name ?? ''; } catch { /* Skipped by the loader. */ }
          entries.push({ path: `./${category.name}/${file}`, name });
        }
      }
      return `export default ${JSON.stringify(entries)};`;
    },
    hotUpdate({ file }) {
      if (!isTuningFile(file)) return;
      const module = this.environment.moduleGraph.getModuleById(resolved);
      if (module) this.environment.moduleGraph.invalidateModule(module);
    },
  };
}

export default defineConfig({
  plugins: [
    presetTuningIndexPlugin(),
    preact({
      devToolsEnabled: process.env.VITE_PREACT_DEVTOOLS === 'true',
      // Prefresh retains detached virtualized sequencer rows as they are replaced
      // during scrolling. Keep long-running development sessions leak-free by
      // default; `yarn start:hmr` remains available for short HMR sessions.
      prefreshEnabled: process.env.VITE_PREACT_PREFRESH === 'true',
      babel: {
        parserOpts: {
          plugins: ['jsx'],
        },
      },
    }),
    svgr({
      svgrOptions: {
        svgoConfig: {
          plugins: [
            { name: 'mergePaths',  active: false },
            { name: 'prefixIds',   active: false },
            { name: 'cleanupIDs',  active: false },
          ],
        },
      },
    })
  ],

  optimizeDeps: {
    rolldownOptions: {
      moduleTypes: { '.js': 'jsx' },
    },
  },

  resolve: {
    alias: {
      scales:               path.resolve(__dirname, 'scales'),
      'react':              'preact/compat',
      'react-dom/test-utils':'preact/test-utils',
      'react-dom':          'preact/compat',
    },
  },

  // Base path: '/' for production (hexatone.plainsound.org), '/hexatone/' for
  // GitHub Pages preview (plainsound.github.io/hexatone). Set VITE_BASE_PATH in CI.
  base: process.env.VITE_BASE_PATH || '/',

  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    'import.meta.env.VITE_BUILD_REVISION': JSON.stringify(buildRevision),
    'import.meta.env.VITE_BUILD_TIME': JSON.stringify(new Date().toISOString()),
    'import.meta.env.VITE_BUILD_TRACKED_CHANGES': JSON.stringify(buildTrackedChanges),
  },

  build: {
    outDir: 'build',
    sourcemap: true,
    chunkSizeWarningLimit: 750,
    rolldownOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        retune: path.resolve(__dirname, 'retune.html'),
        usermanual: path.resolve(__dirname, 'usermanual.html'),
      },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-preact',
              test: /node_modules[\\/]preact[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor-webmidi',
              test: /node_modules[\\/]webmidi[\\/]/,
              priority: 2,
            },
          ],
        },
      },
    },
  },

  server: {
    host: process.env.VITE_DEV_HOST || '127.0.0.1',
    https: resolveDevHttpsConfig(),
  },

  // ── Vitest ──────────────────────────────────────────────────────────────────
  test: {
    // Bound concurrent jsdom environments to avoid CPU contention and timing failures.
    maxWorkers: Math.min(4, availableParallelism()),
    environment: 'jsdom',
    css: false,
    environmentOptions: {
      jsdom: {
        url: 'http://localhost/',
      },
    },
    globals: true,
    setupFiles: ['./vitest.setup.js'],
    include: ['src/**/*.test.{js,jsx}'],

    // Stub static assets imported in tests.
    alias: [
      {
        find: /\.(mp3|wav|ogg|scl|ascl|svg|png|jpg|jpeg|gif|woff|woff2|ttf|eot)(\?.*)?$/,
        replacement: path.resolve(__dirname, '__mocks__/fileMock.js'),
      },
      {
        find: /\.(css|less)$/,
        replacement: path.resolve(__dirname, '__mocks__/styleMock.js'),
      },
    ],
  },
});
