/**
 * Built-in Hexatone tuning library loader.
 *
 * The menu is built from a names index generated at build time
 * (`virtual:preset-tuning-index`, see vite.config.js), so the tuning files are
 * not part of the main chunk. Each file loads on demand:
 *
 * - The default tuning is imported statically, so a fresh start needs no
 *   request.
 * - The tuning restored on reload is loaded before the first render
 *   (`preloadStartupPresetTuning`, called from index.jsx).
 * - All tunings are loaded during idle time after startup
 *   (`preloadAllPresetTunings`), so menu choices and bindings find them ready;
 *   `loadPresetTuning` covers a choice made before that.
 */
import { normalizeTuningRecord } from "../tuning-record.js";
import presetRegistry from "./preset-registry.json";
import presetTuningIndex from "virtual:preset-tuning-index";
import defaultPresetJson from "./marc-sabat-nyky-ensemble/harry-partch-43-tone-just-intonation-scale.json";

function categorySlugFromPath(pathname) {
  const match = pathname.match(/^\.\/([^/]+)\//);
  return match?.[1] ?? "";
}

function fileSlugFromPath(pathname) {
  const match = pathname.match(/\/([^/]+)\.json$/);
  return match?.[1] ?? "";
}

function categoryNameFromSlug(slug) {
  return String(slug ?? "")
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function buildFilePresetTuningGroups({
  jsonModules,
  presetRegistry: registry = presetRegistry,
  normalize = normalizeTuningRecord,
}) {
  const presetsByCategory = new Map();

  for (const [pathname, moduleValue] of Object.entries(jsonModules)) {
    const categorySlug = categorySlugFromPath(pathname);
    if (!categorySlug) continue;
    const preset = normalize(moduleValue?.default ?? moduleValue);
    if (!preset) continue;
    const presetSlug = fileSlugFromPath(pathname);
    const entry = {
      ...preset,
      __fileSlug: presetSlug,
      __path: pathname,
    };
    const existing = presetsByCategory.get(categorySlug) ?? [];
    existing.push(entry);
    presetsByCategory.set(categorySlug, existing);
  }

  const registryCategories = Array.isArray(registry?.categories) ? registry.categories : [];
  const registryBySlug = new Map(
    registryCategories
      .filter((entry) => entry && typeof entry.slug === "string")
      .map((entry) => [entry.slug, entry]),
  );
  const registryOrder = registryCategories
    .map((entry) => entry?.slug)
    .filter((slug) => typeof slug === "string");
  const discoveredSlugs = new Set([...presetsByCategory.keys(), ...registryBySlug.keys()]);

  const categoryEntries = [...discoveredSlugs].map((slug) => {
    const metadata = registryBySlug.get(slug);
    return {
      slug,
      name: metadata?.name ?? categoryNameFromSlug(slug),
      order: Array.isArray(metadata?.presets) ? metadata.presets.map((item) => String(item)) : [],
    };
  });

  categoryEntries.sort((a, b) => {
    const aIndex = registryOrder.indexOf(a.slug);
    const bIndex = registryOrder.indexOf(b.slug);
    const normalizedAIndex = aIndex === -1 ? Number.POSITIVE_INFINITY : aIndex;
    const normalizedBIndex = bIndex === -1 ? Number.POSITIVE_INFINITY : bIndex;
    if (normalizedAIndex !== normalizedBIndex) return normalizedAIndex - normalizedBIndex;
    return a.name.localeCompare(b.name);
  });

  return categoryEntries.map((entry) => {
    const orderIndex = new Map(entry.order.map((slug, index) => [slug, index]));
    const settings = [...(presetsByCategory.get(entry.slug) ?? [])]
      .sort((a, b) => {
        const aIndex = orderIndex.has(a.__fileSlug)
          ? orderIndex.get(a.__fileSlug)
          : Number.POSITIVE_INFINITY;
        const bIndex = orderIndex.has(b.__fileSlug)
          ? orderIndex.get(b.__fileSlug)
          : Number.POSITIVE_INFINITY;
        if (aIndex !== bIndex) return aIndex - bIndex;
        return a.name.localeCompare(b.name);
      })
      .map(({ __fileSlug: _fileSlug, __path: _path, ...preset }) => preset);
    return {
      name: entry.name,
      settings,
    };
  });
}

export const DEFAULT_PRESET_PATH = "./marc-sabat-nyky-ensemble/harry-partch-43-tone-just-intonation-scale.json";

const loaders = import.meta.glob("./*/*.json", { import: "default" });
const pathByName = new Map();
const indexModules = Object.fromEntries(presetTuningIndex.map(({ path, name }) => {
  const trimmed = String(name ?? "").trim();
  if (trimmed) pathByName.set(trimmed, path);
  return [path, { name: trimmed }];
}));

// Menu entries: name and group only. Full records come from peek/load below.
export const presetTuningGroups = buildFilePresetTuningGroups({
  jsonModules: indexModules,
  normalize: (entry) => (entry?.name ? { name: entry.name } : null),
})
  .filter((group) => group.settings.length > 0)
  .map((group) => ({
    ...group,
    settings: group.settings.map((preset) => ({ ...preset, built_in_group: group.name })),
  }));

const groupByName = new Map(presetTuningGroups.flatMap(group =>
  group.settings.map(preset => [preset.name, group.name])));

export const builtinTunings = presetTuningGroups.flatMap(group => group.settings);

export function isPresetTuningName(name) {
  return groupByName.has(String(name ?? "").trim());
}

const records = new Map();
const pending = new Map();

function remember(name, json) {
  const record = normalizeTuningRecord(json);
  if (!record) return null;
  const full = { ...record, built_in_group: groupByName.get(name) ?? record.built_in_group };
  records.set(name, full);
  return full;
}

/** The full record if it is already loaded, otherwise null. */
export function peekPresetTuning(name) {
  return records.get(String(name ?? "").trim()) ?? null;
}

/** Synchronous lookup of a loaded built-in tuning (see peekPresetTuning). */
export const findPresetTuningByName = peekPresetTuning;

// All built-in tunings as one chunk (see all-presets.js), fetched once.
let bundle = null;
const loadBundle = () => (bundle ??= import("./all-presets.js").then(module => module.default));

// single: fetch just this file (startup, before first render) rather than
// the whole bundle.
export function loadPresetTuning(name, { single = false } = {}) {
  const target = String(name ?? "").trim();
  if (records.has(target)) return Promise.resolve(records.get(target));
  const path = pathByName.get(target);
  if (!path || !loaders[path]) return Promise.resolve(null);
  if (!pending.has(target)) {
    const json = single && !bundle ? loaders[path]() : loadBundle().then(all => all[path]);
    pending.set(target, json
      .then(json => remember(target, json))
      .catch(() => null)
      .finally(() => pending.delete(target)));
  }
  return pending.get(target);
}

let allLoaded = null;
export function preloadAllPresetTunings() {
  allLoaded ??= Promise.all(builtinTunings.map(preset => loadPresetTuning(preset.name)));
  return allLoaded;
}

/** Load the built-in tuning that reload will restore, before the first render. */
export function preloadStartupPresetTuning(storage = globalThis) {
  try {
    const session = storage.sessionStorage;
    const source = session?.getItem("hexatone_preset_source");
    let name = source === "builtin" ? session.getItem("hexatone_preset_name") : null;
    // Mirrors restoresOnReload("tunings") without loading the settings registry
    // before the first render.
    const local = storage.localStorage;
    const restoreTunings = (local?.getItem("hexatone_restore_tunings_on_reload") ??
      local?.getItem("hexatone_persist_on_reload")) !== "false";
    if (!source && restoreTunings) {
      const payload = JSON.parse(storage.localStorage.getItem("hexatone_restored_preset_payload") || "null");
      if (payload?.source === "builtin") name = payload.name;
    }
    return name ? loadPresetTuning(name, { single: true }) : Promise.resolve(null);
  } catch {
    return Promise.resolve(null);
  }
}

const defaultName = String(defaultPresetJson?.name ?? "").trim();
export const defaultTuningRecord =
  remember(defaultName, defaultPresetJson) ??
  normalizeTuningRecord(
    {
      name: "Untitled Tuning",
      description: "",
      scale: ["2/1"],
      key_colors_mode: "auto",
    },
    { allowEmptyScale: false },
  );
