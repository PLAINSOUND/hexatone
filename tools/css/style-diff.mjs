#!/usr/bin/env node
/**
 * CSS style diff: renders the app from two source trees in headless Chrome and
 * compares the computed style and box of every visible element.
 *
 *   yarn css:diff                  staged files (the index) against the working tree
 *   yarn css:diff --base HEAD      a commit against the working tree
 *   yarn css:diff --widths 1200,375 --only sequencer
 *   yarn css:diff --strict         exit 1 when anything differs
 *   yarn css:diff --shots DIR      also save a screenshot of each side
 *
 * A pure CSS refactor should report no differences. A deliberate layout
 * change should report exactly the elements it means to move.
 *
 * Uses the installed Chrome (Playwright's "chrome" channel), not a downloaded
 * browser. Starts its own Vite servers on free ports and stops them at the end.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Child mode: one Vite server per process (two in one process load Preact
// twice). Prints its URL, then serves until the parent stops it.
if (process.argv[2] === "--serve") {
  const [root, cacheDir] = process.argv.slice(3);
  const server = await createServer({
    root, configFile: path.join(root, "vite.config.js"), logLevel: "error", cacheDir,
    server: { port: 0, host: "127.0.0.1", https: false },
  });
  await server.listen();
  console.log(`URL ${server.resolvedUrls.local[0]}`);
  process.on("SIGTERM", () => server.close().then(() => process.exit(0)));
  await new Promise(() => {});
}

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const base = option("base", "index");
const strict = args.includes("--strict");
const only = option("only", "")?.split(",").filter(Boolean);
const limit = Number(option("limit", 40));
const shots = option("shots", "");
if (shots) fs.mkdirSync(shots, { recursive: true });

// Width × height, and whether the page is a touch phone.
const VIEWPORTS = {
  1200: { width: 1200, height: 900 },
  768: { width: 768, height: 1024 },
  414: { width: 414, height: 896, phone: true },
  375: { width: 375, height: 812, phone: true },
  320: { width: 320, height: 640, phone: true },
  "844x390": { width: 844, height: 390, phone: true },
};
const viewports = option("widths", Object.keys(VIEWPORTS).join(",")).split(",").map(key => {
  if (!VIEWPORTS[key]) throw new Error(`Unknown width ${key}: use ${Object.keys(VIEWPORTS).join(", ")}`);
  return [key, VIEWPORTS[key]];
});

const PROPS = [
  "display", "position", "top", "right", "bottom", "left", "z-index", "box-sizing",
  "width", "height", "min-width", "max-width", "min-height", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-color", "border-radius", "outline-style",
  "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis",
  "align-items", "align-self", "justify-content", "justify-self", "justify-items",
  "gap", "row-gap", "column-gap", "grid-template-columns", "grid-template-rows", "grid-column", "grid-row",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
  "text-align", "text-decoration-line", "white-space", "vertical-align", "font-variant-numeric",
  "color", "background-color", "background-image", "box-shadow", "opacity", "visibility",
  "transform", "overflow-x", "overflow-y", "scrollbar-gutter", "overscroll-behavior-x",
  "cursor", "touch-action", "user-select", "pointer-events", "appearance",
];

// Parts of the page that change by themselves: audio notices depend on what
// the machine can play and on files outside Git, not on the CSS.
const IGNORE = [".audio-recovery-alert", "[role=status]", "[aria-live]"];

// Each scenario leaves the page in a state to measure. Steps are written to
// tolerate a missing control, so a scenario still reports what it reached.
const SCENARIOS = {
  hexatone: async () => {},
  sequencer: async page => {
    await tab(page, "SEQUENCER");
    await page.getByLabel("Number of empty snapshots").fill("4");
    await page.getByRole("button", { name: "Append Empty Snapshot(s)" }).click();
    await page.getByRole("button", { name: "Show Copy & Insert settings" }).click();
    await click(page, "Add Bar");
    await click(page, "Add Tempo");
    await click(page, "Start Marker");
    await page.getByLabel("Repeat end").first().fill("3").catch(() => {});
    await click(page, "End Marker");
  },
  "sequencer-confirm": async page => {
    await SCENARIOS.sequencer(page);
    await page.getByLabel("copy snapshot range end").fill("2");
    await click(page, /^Delete All Selected Events in Range/);
  },
  sounds: page => tab(page, "SOUNDS"),
  midi: page => tab(page, "MIDI"),
  bind: page => tab(page, "BIND"),
  calc: page => tab(page, "CALC"),
  manual: page => tab(page, "MANUAL"),
};
const scenarios = Object.entries(SCENARIOS).filter(([name]) => !only.length || only.includes(name));

async function tab(page, name) {
  await page.getByRole("tab", { name, exact: true }).click();
  await page.waitForTimeout(300);
}

async function click(page, name) {
  const button = page.getByRole("button", { name, exact: typeof name === "string" }).first();
  await button.click({ timeout: 1500 }).catch(() => console.error(`  (no ${name} button)`));
}

function exportTree(ref) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hexatone-css-base-"));
  if (ref === "index") {
    execFileSync("git", ["checkout-index", "-a", `--prefix=${dir}/`], { cwd: repo });
  } else {
    const archive = execFileSync("git", ["archive", ref], { cwd: repo, maxBuffer: 1 << 30 });
    execFileSync("tar", ["-x", "-C", dir], { input: archive, maxBuffer: 1 << 30 });
  }
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"));
  // Built assets Git ignores (SuperSonic, SoundFonts) come from the working
  // tree, so audio starts the same way on both sides.
  for (const entry of fs.readdirSync(path.join(repo, "public"))) {
    const target = path.join(dir, "public", entry);
    if (!fs.existsSync(target)) fs.symlinkSync(path.join(repo, "public", entry), target);
  }
  return dir;
}

// Each server gets its own dependency cache, apart from node_modules/.vite:
// two optimisers in one cache load Preact twice, and the cache belongs to
// whichever dev server is already running.
function serve(root, cacheDir) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve", root, cacheDir],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  // The exported tree has no .git, so vite.config.js's version lookup complains.
  child.stderr.on("data", chunk => {
    const text = String(chunk).split("\n").filter(line => line && !/not a git repository/.test(line)).join("\n");
    if (text) console.error(text);
  });
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", chunk => {
      output += chunk;
      const url = /URL (\S+)/.exec(output)?.[1];
      if (url) resolve({ server: child, url });
    });
    child.on("exit", code => reject(new Error(`Vite server for ${root} exited (${code})`)));
  });
}

async function measure(browser, url, viewport, scenario, shot) {
  const page = await browser.newPage({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: !!viewport.phone, hasTouch: !!viewport.phone,
  });
  try {
    await page.goto(url, { waitUntil: "networkidle" });
    await scenario(page);
    await page.waitForTimeout(250);
    // Finished animations, and endless ones (spinners) held at their start.
    await page.evaluate(() => document.getAnimations().forEach(a => {
      if (a.effect?.getComputedTiming().endTime === Infinity) { a.pause(); a.currentTime = 0; } else a.finish();
    }));
    if (shot) await page.screenshot({ path: shot, fullPage: true });
    return await page.evaluate(([props, ignore]) => {
      const skip = el => ignore.some(sel => el.closest(sel));
      // Position among siblings of the same tag, not counting skipped ones,
      // so a notice on one side only does not shift every key after it.
      const key = el => {
        const parts = [];
        for (let e = el; e && e !== document.body; e = e.parentElement) {
          const peers = [...(e.parentElement?.children ?? [])].filter(c => c.tagName === e.tagName && !skip(c));
          parts.unshift(e.tagName.toLowerCase() + peers.indexOf(e));
        }
        return parts.join("/");
      };
      const out = {};
      for (const el of document.querySelectorAll("body *")) {
        if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || skip(el)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none") continue;
        const r = el.getBoundingClientRect();
        const before = getComputedStyle(el, "::before");
        const after = getComputedStyle(el, "::after");
        out[key(el)] = {
          name: (typeof el.className === "string" && el.className.trim().split(/\s+/)[0]) || el.tagName.toLowerCase(),
          class: typeof el.className === "string" ? el.className : "",
          box: [r.x, r.y, r.width, r.height].map(v => Math.round(v * 10) / 10).join(","),
          ...Object.fromEntries(props.map(p => [p, cs.getPropertyValue(p)])),
          "::before": [before.content, before.width, before.backgroundColor].join(" "),
          "::after": [after.content, after.left, after.right, after.fontSize, after.backgroundColor].join(" "),
        };
      }
      return out;
    }, [PROPS, IGNORE]);
  } finally {
    await page.close();
  }
}

function compare(a, b) {
  const styles = [];
  const renamed = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!a[key] || !b[key]) {
      styles.push(`${a[key] ? "removed" : "added"} ${(a[key] ?? b[key]).name}  (${key})`);
      continue;
    }
    if (a[key].class !== b[key].class) renamed.push(`${a[key].class || "-"} → ${b[key].class || "-"}`);
    const changed = Object.keys(a[key]).filter(p => p !== "class" && p !== "name" && a[key][p] !== b[key][p]);
    if (changed.length) {
      styles.push(`${b[key].name}: ${changed.map(p => `${p} ${a[key][p]} → ${b[key][p]}`).join("; ")}`);
    }
  }
  return { styles, renamed: [...new Set(renamed)] };
}

const baseDir = exportTree(base);
const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hexatone-css-vite-"));
const servers = [];
let total = 0;
try {
  const before = await serve(baseDir, path.join(cacheRoot, "base"));
  servers.push(before.server);
  const after = await serve(repo, path.join(cacheRoot, "work"));
  servers.push(after.server);
  console.log(`Base: ${base === "index" ? "staged files" : base}   Compared: working tree`);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    // A fresh cache optimises dependencies on the first visit and reloads:
    // visit each server once and wait for that to settle before measuring.
    for (const { url } of [before, after]) {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: "networkidle" });
      await page.waitForTimeout(3000);
      await page.reload({ waitUntil: "networkidle" });
      await page.close();
    }
    for (const [width, viewport] of viewports) {
      for (const [name, scenario] of scenarios) {
        const shot = side => shots && path.join(shots, `${width}-${name}-${side}.png`);
        const [a, b] = [await measure(browser, before.url, viewport, scenario, shot("before")),
          await measure(browser, after.url, viewport, scenario, shot("after"))];
        const { styles, renamed } = compare(a, b);
        total += styles.length;
        const count = Object.keys(b).length;
        console.log(`${width.padEnd(8)}${name.padEnd(19)}${count} elements, ${styles.length ? `${styles.length} differ` : "same"}` +
          (renamed.length ? `, ${renamed.length} class renames` : ""));
        for (const line of styles.slice(0, limit)) console.log(`    ${line}`);
        if (styles.length > limit) console.log(`    … ${styles.length - limit} more`);
        for (const line of renamed.slice(0, 10)) console.log(`    class: ${line}`);
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  for (const child of servers) child.kill("SIGTERM");
  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.rmSync(cacheRoot, { recursive: true, force: true });
}
console.log(total ? `${total} elements differ.` : "No differences.");
if (strict && total) process.exitCode = 1;
