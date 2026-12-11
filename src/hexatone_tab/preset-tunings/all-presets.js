// Every built-in tuning in one chunk, so loading them all costs one request
// instead of one per file. The plugin in vite.config.js inlines the JSON.
export { default } from "virtual:preset-tuning-bundle";
