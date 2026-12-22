/** Adapts the external OSC layer ports to isolated local scsynth groups.
 * Keeps performance.now() scheduling on the audio clock, not animation frames.
 * This transport exclusively owns its engine; panic may clear its scheduler.
 */
import { SC_LAYERS } from "../supercollider-layers.js";
import { getOutputTransaction, scheduledOutputTime } from "../../midi/output-transaction.js";
import { warnLog } from "../../../debug/logging.js";
import { audioAttackAllowed } from "../attack-gate.js";
import { getLatencyMeasurementEnabled, recordTouchAudio, recordTouchRender } from "../runtime-diagnostics.js";
import { createOutputDiagnostics } from "./output-diagnostics.js";

// Retiring engines no longer belong to the active output graph, but PANIC
// must still reach them. Bound overlap during repeated output toggles.
const retiring = new Set();
export function stopRetiredSuperSonicOutputs() {
  for (const stop of [...retiring]) stop();
}

function endsNode(address, args) {
  return address === "/n_free" || (address === "/n_set" && args.some((value, index) =>
    index % 2 === 1 && value === "gate" && args[index + 1] <= 0));
}

export function createLocalOscTransport(sonic, encodeBundle, dispose) {
  const outputDiagnostics = createOutputDiagnostics(sonic);
  const groups = new Map(SC_LAYERS.map(layer => [layer.port, layer.group]));
  const nodes = new Map();
  const tails = new Map();
  const scheduledAttacks = new Map();
  let guardedReleases = 0;
  const touchStarts = new Map();
  const recentAttacks = [];
  const serverFailures = [];
  const queueRefusals = [];
  const sendErrors = [];
  let sendErrorCount = 0;
  const refusalCounts = {};
  let scheduledMessages = 0;
  let immediateMessages = 0;
  const remember = (list, value, limit) => {
    list.push(value);
    if (list.length > limit) list.shift();
  };
  let tailLimit = 64;
  let closed = false;
  let purging = false;
  let purgePromise = null;
  let pending = [];
  let draining = false;
  let drainTimer;
  const finish = () => {
    if (closed) return;
    closed = true;
    pending = [];
    touchStarts.clear();
    clearTimeout(drainTimer);
    retiring.delete(finish);
    sonic.node?.disconnect();
    if (!purging) dispose();
  };
  const dispatch = (address, args, timestamp) => {
    if (closed) return;
    if (address === "/s_new" && !audioAttackAllowed(sonic.audioContext)) return;
    if (purging) { pending.push([address, args, timestamp]); return; }
    if (address === "/s_new") {
      const id = recordTouchAudio("supersonic", sonic.audioContext,
        Number.isFinite(timestamp) ? timestamp - performance.now() : 0);
      if (id != null) {
        if (touchStarts.size >= 180) touchStarts.delete(touchStarts.keys().next().value);
        touchStarts.set(args[1], { id, submittedAt: performance.now() });
      }
    }
    const delay = Number.isFinite(timestamp) ? (timestamp - performance.now()) / 1000 : 0;
    // Per-attack history is measurement-only: no allocation on the live note
    // path unless Measure audio latency is enabled.
    if (address === "/s_new" && getLatencyMeasurementEnabled()) {
      const controls = {};
      for (let i = 4; i + 1 < args.length; i += 2) controls[args[i]] = args[i + 1];
      remember(recentAttacks, { submittedAtMs: performance.now(), nodeId: args[1],
        synthDef: args[0], group: args[3], timestamped: Number.isFinite(timestamp),
        delayMs: Math.max(0, delay * 1000), controls,
        nonFiniteControls: Object.keys(controls).filter(key =>
          typeof controls[key] === "number" && !Number.isFinite(controls[key])),
        acknowledgedAtMs: null, endedAtMs: null }, 24);
    }
    const scheduled = delay > 0 || (Number.isFinite(timestamp) && !!getOutputTransaction());
    let time;
    try {
      time = scheduled ? scheduledOutputTime(sonic.audioContext, timestamp, sonic.clock) : null;
      // Consecutive cue transactions can read the same block clock while
      // performance.now() advances. Order gates on the final OSC clock so a
      // release cannot run before /s_new or in its first render block.
      const attack = scheduledAttacks.get(args[0]);
      if (attack != null && endsNode(address, args)) {
        const { renderQuantumSize = 128, sampleRate = 48000 } = sonic.audioContext;
        const earliest = attack + renderQuantumSize / sampleRate;
        if ((time ?? scheduledOutputTime(sonic.audioContext, undefined, sonic.clock)) < earliest) {
          time = earliest;
          guardedReleases++;
        }
      }
      if (time != null) scheduledMessages++;
      else immediateMessages++;
      if (time != null) sonic.sendOSC(encodeBundle(time, [[address, ...args]]));
      else sonic.send(address, ...args);
      if (address === "/s_new" && time != null) scheduledAttacks.set(args[1], time);
      if (address === "/n_free") scheduledAttacks.delete(args[0]);
    } catch (error) {
      sendErrorCount++;
      remember(sendErrors, { receivedAtMs: performance.now(), address,
        message: String(error?.message ?? error), scheduled: time != null }, 12);
      throw error;
    }
  };
  for (const group of groups.values()) sonic.send("/g_new", group, 0, 0);
  const pruneTails = (port, timestamp) => {
    const layerTails = [...tails].filter(([, owner]) => owner === port);
    for (const [id] of layerTails.slice(0, Math.max(0, layerTails.length - tailLimit))) {
      // Negative gate forces EnvGen to finish in 50 ms, avoiding a hard cut.
      dispatch("/n_set", [id, "gate", -1.05], timestamp);
      tails.delete(id);
    }
  };
  sonic.on("in", message => {
    if (message[0] === "/clockwork/error") {
      const [, address, reason, generation] = message;
      const category = reason === "ring full" ? "ring full" :
        reason === "too big" ? "too big" : reason === "no instance" ? "no instance" : "other";
      refusalCounts[category] = (refusalCounts[category] || 0) + 1;
      remember(queueRefusals, { receivedAtMs: performance.now(), address, reason, generation,
        transient: reason === "ring full" }, 24);
      // Refusals are observations, not permission to replay stale notes.
    }
    if (message[0] === "/fail") {
      remember(serverFailures, { receivedAtMs: performance.now(), command: message[1],
        details: message.slice(2) }, 12);
    }
    if (message[0] === "/n_go" || message[0] === "/n_end") {
      const attack = recentAttacks.find(item => item.nodeId === message[1]);
      if (attack) attack[message[0] === "/n_go" ? "acknowledgedAtMs" : "endedAtMs"] = performance.now();
    }
    if (message[0] === "/n_go") {
      const trace = touchStarts.get(message[1]);
      if (trace) recordTouchRender(trace.id, {
        nodeStartAcknowledgementMs: performance.now() - trace.submittedAt,
        renderConfirmation: "SuperSonic node-start acknowledgement received; includes return-message delay, not audible onset",
      });
      touchStarts.delete(message[1]);
    }
    if (message[0] === "/n_end") {
      scheduledAttacks.delete(message[1]);
      touchStarts.delete(message[1]);
      nodes.delete(message[1]);
      tails.delete(message[1]);
      if (draining && !nodes.size) finish();
    }
  });
  return {
    // Includes scheduled attacks immediately; /n_end removes only its own id.
    hasNode(id) { return !closed && nodes.has(id); },
    hasVoices: () => !closed && nodes.size > 0,
    // Cheap readiness check: a closed transport drops every later message.
    isClosed: () => closed,
    // Teardown must let an in-flight upstream purge release its port listener.
    // SuperSonic bounds this acknowledgement even when its worklet is gone.
    pendingPurge: () => purgePromise,
    prepareDiagnostics: async () => {
      if (typeof sonic.getDeviceScope !== "function" || closed) return;
      outputDiagnostics();
      // Two observations allow the report to distinguish silence from a
      // frozen scope, including the initial postMessage copy request.
      await new Promise(resolve => setTimeout(resolve, 50));
      outputDiagnostics();
      await new Promise(resolve => setTimeout(resolve, 50));
    },
    setTailPruning(percentage) {
      // 64 tails per layer at 0%, 16 at 100%; held voices are never counted.
      tailLimit = Math.round(64 - 48 * Math.max(0, Math.min(1, percentage)));
      for (const port of groups.keys()) pruneTails(port);
    },
    getDiagnostics() {
      const queueDiagnostics = {
        counts: { ...refusalCounts },
        recent: queueRefusals.map(refusal => ({ ...refusal })),
        sendErrorCount,
        sendErrors: sendErrors.map(error => ({ ...error })),
        meaning: "Clockwork refused these messages. Ring full is transient; too big requires a smaller message. No automatic retries.",
      };
      try {
        const metrics = sonic.getMetrics();
        const tree = sonic.getRawTree();
        return {
          info: sonic.getInfo?.() ?? null,
          metrics,
          nodes: { count: tree.nodeCount, droppedCount: tree.droppedCount, trackedLayerNodes: nodes.size },
          outputPeak: tree.nodes?.reduce((peak, node) => Math.max(peak, node.outPeak || 0), 0),
          deviceOutput: outputDiagnostics(),
          transport: { pending: pending.length, purging, draining, closed },
          dispatch: { scheduledMessages, immediateMessages, guardedReleases,
            queueRefusals: queueDiagnostics,
            recentAttacks: recentAttacks.map(attack => ({ ...attack, controls: { ...attack.controls },
              nonFiniteControls: [...attack.nonFiniteControls] })),
            serverFailures: serverFailures.map(failure => ({ ...failure, details: [...failure.details] })),
            meaning: "Timestamped is not a sequence identifier: live output handovers may also be scheduled. Node acknowledgements do not prove audible output." },
          audioContext: {
            state: sonic.audioContext?.state ?? null,
            currentTime: sonic.audioContext?.currentTime ?? null,
            sampleRate: sonic.audioContext?.sampleRate ?? null,
            baseLatency: sonic.audioContext?.baseLatency ?? null,
            outputLatency: sonic.audioContext?.outputLatency ?? null,
          },
        };
      } catch (error) { return { metricsError: error.message, trackedLayerNodes: nodes.size,
        dispatch: { queueRefusals: queueDiagnostics } }; }
    },
    prepare: () => sonic.audioContext.resume(),
    send(address, typedArgs, port, timestamp) {
      if (closed || draining || !groups.has(port)) return;
      if (address === "/s_new" && !audioAttackAllowed(sonic.audioContext)) return;
      const group = groups.get(port);
      const args = typedArgs.map(arg => arg.value);
      if (address === "/s_new") {
        args[0] = `hexlab_${args[0]}`;
        args[3] = group;
        nodes.set(args[1], port);
      } else if (address === "/g_freeAll") {
        args[0] = group;
        for (const [id, owner] of nodes) if (owner === port) {
          scheduledAttacks.delete(id);
          nodes.delete(id);
          tails.delete(id);
        }
      } else if (address === "/n_set" && args[0] === 1) {
        args[0] = group; // Broadcast controls only to this layer, never root.
      } else if ((address === "/n_set" || address === "/n_free") && nodes.get(args[0]) !== port) {
        return; // Naturally completed one-shots can still have logical key owners.
      }
      dispatch(address, args, timestamp);
      if (address === "/n_set" && args[0] !== group) {
        for (let i = 1; i < args.length; i += 2) if (args[i] === "gate" && args[i + 1] === 0) {
          tails.set(args[0], port);
          pruneTails(port, timestamp);
        }
      }
      if (address === "/n_free") { nodes.delete(args[0]); tails.delete(args[0]); }
    },
    cancelScheduled() {
      if (closed) return;
      if (purging) {
        // A repeated cancellation must discard queued attacks, not erase the
        // silence commands waiting for this same purge acknowledgement.
        // allSoundOff followed by clearRecoveryEvents otherwise loses its
        // /g_deepFree, leaving orphan voices in a parked warm engine.
        pending = pending.filter(([address, args]) =>
          address === "/g_deepFree" || address === "/g_freeAll" || endsNode(address, args));
        return purgePromise;
      }
      pending = [];
      scheduledAttacks.clear();
      purging = true;
      // First acknowledge the worklet purge, then clear in the OSC stream too:
      // 0.92's purge marks due ingress stale but preserves future bundles still
      // in the ring. The ordered /clearSched follows those bundles and cancels
      // them before cleanup and fresh attacks are released through this barrier.
      purgePromise = sonic.purge().then(() => {
        purging = false;
        if (closed) { dispose(); return; }
        sonic.send("/clearSched");
        const messages = pending;
        pending = [];
        messages.forEach(message => dispatch(...message));
      }).catch(error => {
        closed = true;
        pending = [];
        dispose();
        warnLog("SuperSonic purge failed; closed output for safety", error);
      });
      return purgePromise;
    },
    _flushBundles() {}, // Messages already handed to the audio-thread scheduler.
    panic() {
      if (closed) return;
      this.cancelScheduled();
      scheduledAttacks.clear();
      nodes.clear();
      tails.clear();
      // This transport owns the entire local engine. Keep its groups, but
      // remove all synths, including any no longer represented by a JS voice.
      dispatch("/g_deepFree", [0]);
    },
    release({ graceful = false } = {}) {
      if (closed) return;
      if (graceful && nodes.size) {
        if (draining) return;
        draining = true;
        // Cancel future attacks, then re-send gates: the purge may also have
        // removed the ordinary OSC gate releases sent just before shutdown.
        this.cancelScheduled();
        for (const group of groups.values()) dispatch("/n_set", [group, "gate", 0]);
        retiring.add(finish);
        while (retiring.size > 4) retiring.values().next().value();
        // Normally /n_end disposes sooner. Cover cancelled, never-created nodes
        // and suspended browsers without retaining an engine indefinitely.
        drainTimer = setTimeout(finish, 8000);
        return;
      }
      closed = true;
      clearTimeout(drainTimer);
      retiring.delete(finish);
      pending = [];
      sonic.send("/clearSched");
      for (const group of groups.values()) sonic.send("/g_freeAll", group);
      scheduledAttacks.clear();
      nodes.clear();
      // A purge has an in-flight worklet acknowledgement. Do not destroy its
      // port before that reply; disconnect now for silence, dispose after it.
      if (purging) sonic.node?.disconnect();
      else dispose();
    },
  };
}
