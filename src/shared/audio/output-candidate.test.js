import { expect, it, vi } from "vitest";
import { createOutputCandidateRequests } from "./output-candidate.js";

it("cancels in-flight construction and permits a new request for the same key", async () => {
  const request = createOutputCandidateRequests();
  const options = { isCurrent: () => true, adopt: vi.fn() };
  let signal;
  const work = request("A", (candidateSignal) => {
    signal = candidateSignal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled"))));
  }, options);
  const rejection = expect(work).rejects.toThrow("cancelled");
  await Promise.resolve();
  request.cancelAll();
  expect(signal.aborted).toBe(true);
  await rejection;
  const candidate = { shutdown: vi.fn() };
  await expect(request("A", () => candidate, options)).resolves.toBe(candidate);
});

it("evicts failed requests so the same key can retry", async () => {
  const request = createOutputCandidateRequests();
  const options = { isCurrent: () => true, adopt: vi.fn() };
  await expect(request("A", () => { throw new Error("failed"); }, options)).rejects.toThrow("failed");
  const candidate = { shutdown: vi.fn() };
  await expect(request("A", () => candidate, options)).resolves.toBe(candidate);
  expect(options.adopt).toHaveBeenCalledOnce();
  expect(candidate.shutdown).not.toHaveBeenCalled();
});

it("disposes a shared candidate once when all requesting builds are cancelled", async () => {
  const request = createOutputCandidateRequests();
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const create = vi.fn(() => pending);
  const adopt = vi.fn();
  let current = true;
  const first = request("A", create, { isCurrent: () => current, adopt });
  const second = request("A", create, { isCurrent: () => current, adopt });
  expect(first).toBe(second);
  await Promise.resolve();
  current = false;
  const candidate = { shutdown: vi.fn() };
  resolve(candidate);
  await expect(second).resolves.toBeNull();
  expect(create).toHaveBeenCalledOnce();
  expect(candidate.shutdown).toHaveBeenCalledOnce();
  expect(adopt).not.toHaveBeenCalled();
});

it("does not begin construction after a request is cancelled", async () => {
  const request = createOutputCandidateRequests();
  const create = vi.fn();
  await expect(request("A", create, { isCurrent: () => false, adopt: vi.fn() })).resolves.toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("lets construction check it is still current after a lazy import", async () => {
  const request = createOutputCandidateRequests();
  let current = true;
  let loaded;
  const moduleLoad = new Promise((resolve) => { loaded = resolve; });
  const construct = vi.fn(() => ({ shutdown: vi.fn() }));
  const work = request("mpe", (_signal, isCurrent) =>
    moduleLoad.then(() => (isCurrent() ? construct() : null)), { isCurrent: () => current, adopt: vi.fn() });
  await Promise.resolve();
  current = false; // the output selection changed during the import
  loaded();
  await expect(work).resolves.toBeNull();
  expect(construct).not.toHaveBeenCalled(); // no setup or panic reached the old port
});
