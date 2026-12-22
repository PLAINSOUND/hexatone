/** Stage checksum-verified, committed engine assets for dev and production.
 * Native compilation is only needed when maintainers update the vendor bundle.
 */
import { SC_SYNTH_DEFS } from "../../src/shared/audio/supercollider-layers.js";
import { copyFile, mkdir, access, readFile, readdir, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
const root = new URL("../../", import.meta.url);
const bundle = new URL("vendor/supersonic/", root);
const manifest = JSON.parse(await readFile(new URL("manifest.json", bundle), "utf8"));
const version = manifest.version.replace(/-dfm1$/, "");
for (const name of [
  "node_modules/supersonic-scsynth/package.json",
  "node_modules/supersonic-scsynth-core/package.json",
  "vendor/supersonic/client/package.json",
  "vendor/supersonic/core/package.json",
]) {
  const pkg = JSON.parse(await readFile(new URL(name, root), "utf8"));
  if (pkg.version !== version) throw new Error(`SuperSonic client/core version mismatch: ${name} is ${pkg.version}, expected ${version}`);
}
for (const [path, expected] of Object.entries(manifest.files)) {
  const actual = createHash("sha256").update(await readFile(new URL(path, bundle))).digest("hex");
  if (actual !== expected) throw new Error(`SuperSonic asset checksum mismatch: ${path}`);
}
const assets = [
  ["node_modules/supersonic-scsynth/dist/", "client/"],
  ["vendor/supersonic/core/", "core/"],
  ["vendor/supersonic/sources/", "sources/"],
  ["vendor/supersonic/manifest.json", "manifest.json"],
  ["vendor/supersonic/README.md", "README.md"],
];
for (const name of SC_SYNTH_DEFS) {
  assets.push([`vendor/supersonic/synthdefs/hexlab_${name}.scsyndef`, `synthdefs/hexlab_${name}.scsyndef`]);
}
assets.push(["node_modules/supersonic-scsynth/COPYING", "CLIENT-COPYING"]);
// Check all prerequisites before changing the staged asset set.
for (const [source] of assets) await access(new URL(source, root));
// Copy only changed files: deleting and re-adding unchanged ones while a dev
// server runs can leave Vite serving index.html in their place.
// Hashed chunks change between versions, so client/ and core/ are pruned:
// an old client/worklet must not be precached beside its replacement.
const sameBytes = async (a, b) => {
  try {
    return (await readFile(a)).equals(await readFile(b));
  } catch {
    return false;
  }
};
async function sync(source, target, prune) {
  if (!(await stat(source)).isDirectory()) {
    if (await sameBytes(source, target)) return;
    await mkdir(new URL("./", target), { recursive: true });
    await copyFile(source, target);
    return;
  }
  await mkdir(target, { recursive: true });
  const names = await readdir(source);
  for (const name of names) {
    const isDir = (await stat(new URL(name, source))).isDirectory();
    await sync(new URL(name + (isDir ? "/" : ""), source), new URL(name + (isDir ? "/" : ""), target), prune);
  }
  if (!prune) return;
  for (const name of await readdir(target)) {
    if (!names.includes(name)) await rm(new URL(name, target), { recursive: true, force: true });
  }
}
for (const [source, target] of assets) {
  await sync(new URL(source, root), new URL(`public/supersonic/${target}`, root), /^(client|core)\//.test(target));
}
console.log("Staged local SuperSonic + DFM1 assets in public/supersonic");
