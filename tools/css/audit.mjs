#!/usr/bin/env node
/**
 * CSS audit: a report, never a failure. Lists what stylelint cannot see:
 *
 *  - class names no source file mentions (names built in code are allowed
 *    through DYNAMIC_PREFIXES below);
 *  - custom properties defined but never read;
 *  - grouped rules whose values a later single-selector rule overrides;
 *  - per file: rules, !important, @media blocks, and how they moved since
 *    the saved baseline;
 *  - media queries that are not one of the named breakpoints.
 *
 *   yarn css:audit          report against tools/css/audit-baseline.json
 *   yarn css:audit --save   report, then save the counts as the new baseline
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const baselinePath = path.join(repo, "tools/css/audit-baseline.json");
const save = process.argv.includes("--save");

// Class names assembled in code from a prefix and a value, e.g.
// `disclosure-toggle-glyph--${collapsed ? "collapsed" : "expanded"}`.
const DYNAMIC_PREFIXES = [
  "disclosure-toggle-glyph--",
  "sequencer-event-row--",
  "settings-range-slider",
];

// Breakpoints that have a name (layout-queries.js); any other query is listed.
const NAMED_QUERIES = new Set([
  "(max-width: 480px)",
  "(width > 480px)",
  "(max-height: 500px) and (orientation: landscape)",
  "(max-width: 600px) and (orientation: portrait), (max-height: 500px) and (orientation: landscape)",
  "(max-width: 480px), (max-height: 500px) and (orientation: landscape) and (pointer: coarse)",
]);

const walk = (dir, test, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, test, out);
    else if (test(entry.name)) out.push(full);
  }
  return out;
};

const cssFiles = walk(path.join(repo, "src"), name => name.endsWith(".css")).sort();
const codeFiles = [
  ...walk(path.join(repo, "src"), name => /\.(jsx?|mjs)$/.test(name) && !/\.test\./.test(name)),
  ...fs.readdirSync(repo).filter(name => name.endsWith(".html")).map(name => path.join(repo, name)),
];
const code = codeFiles.map(file => fs.readFileSync(file, "utf8")).join("\n");
const allCss = cssFiles.map(file => fs.readFileSync(file, "utf8")).join("\n");
const rel = file => path.relative(repo, file);
const where = node => `${rel(node.source.input.file)}:${node.source.start.line}`;

const unusedClasses = [];
const definedProps = new Map();
const overrides = [];
const queries = new Map();
const counts = {};

for (const file of cssFiles) {
  const root = postcss.parse(fs.readFileSync(file, "utf8"), { from: file });
  const fileCounts = { rules: 0, important: 0, media: 0 };
  counts[rel(file)] = fileCounts;
  const seen = new Set();
  const rules = [];

  root.walkAtRules("media", node => {
    fileCounts.media += 1;
    const query = node.params.replace(/\s+/g, " ").trim();
    if (!NAMED_QUERIES.has(query)) queries.set(query, [...(queries.get(query) ?? []), where(node)]);
  });
  root.walkDecls(decl => {
    if (decl.important) fileCounts.important += 1;
    if (decl.prop.startsWith("--") && !definedProps.has(decl.prop)) definedProps.set(decl.prop, where(decl));
  });
  root.walkRules(rule => {
    if (rule.parent?.type === "atrule" && /keyframes/.test(rule.parent.name)) return;
    fileCounts.rules += 1;
    for (const [, name] of rule.selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (code.includes(name) || DYNAMIC_PREFIXES.some(prefix => name.startsWith(prefix))) continue;
      unusedClasses.push(`${where(rule)}  .${name}`);
    }
    const context = [];
    for (let p = rule.parent; p && p.type !== "root"; p = p.parent) context.unshift(`${p.name} ${p.params}`);
    rules.push({ rule, context: context.join(" > "), selectors: rule.selectors.map(s => s.trim()) });
  });

  // A later rule for one member of a group, in the same @media context,
  // overriding a value the group set: the group's value is dead for it.
  rules.forEach((group, i) => {
    if (group.selectors.length < 2) return;
    const props = new Map();
    group.rule.each(node => { if (node.type === "decl" && !node.important) props.set(node.prop, node.value); });
    for (const later of rules.slice(i + 1)) {
      if (later.context !== group.context || later.selectors.length !== 1) continue;
      if (!group.selectors.includes(later.selectors[0])) continue;
      const over = [];
      later.rule.each(node => { if (node.type === "decl" && props.has(node.prop)) over.push(node.prop); });
      if (over.length) overrides.push(`${where(group.rule)} → ${where(later.rule)}  ${later.selectors[0]}: ${over.join(", ")}`);
    }
  });
}

const unusedProps = [...definedProps].filter(([prop]) => {
  const reads = allCss.split(`var(${prop}`).length - 1;
  return !reads && !code.includes(prop);
}).map(([prop, at]) => `${at}  ${prop}`);

const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : {};
const delta = (now, then) => (then === undefined || now === then ? "" : ` (${now > then ? "+" : ""}${now - then})`);

const section = (title, lines) => {
  console.log(`\n${title}: ${lines.length}`);
  for (const line of lines) console.log(`  ${line}`);
};

console.log("CSS audit (report only)");
section("Class names no source file mentions", unusedClasses);
section("Custom properties never read", unusedProps);
section("Group values a later rule overrides", overrides);
section("Media queries without a name", [...queries].map(([query, at]) => `${query}  [${at.length}: ${at.join(", ")}]`));

console.log("\nPer file: rules, !important, @media");
const total = { rules: 0, important: 0, media: 0 };
for (const [file, c] of Object.entries(counts)) {
  const b = baseline[file] ?? {};
  for (const key of Object.keys(total)) total[key] += c[key];
  console.log(`  ${file.padEnd(44)} ${String(c.rules).padStart(5)}${delta(c.rules, b.rules).padEnd(7)}` +
    `${String(c.important).padStart(4)}${delta(c.important, b.important).padEnd(6)}` +
    `${String(c.media).padStart(4)}${delta(c.media, b.media)}`);
}
const bt = baseline.total ?? {};
console.log(`  ${"total".padEnd(44)} ${String(total.rules).padStart(5)}${delta(total.rules, bt.rules).padEnd(7)}` +
  `${String(total.important).padStart(4)}${delta(total.important, bt.important).padEnd(6)}` +
  `${String(total.media).padStart(4)}${delta(total.media, bt.media)}`);

if (save) {
  fs.writeFileSync(baselinePath, JSON.stringify({ ...counts, total }, null, 2) + "\n");
  console.log(`\nSaved ${rel(baselinePath)}.`);
}
