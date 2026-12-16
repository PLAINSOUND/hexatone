// Gate for new notes on each AudioContext. Every block has an owner:
// - "interruption": set here when a note meets a suspended, interrupted or
//   frozen context. A running state alone does not lift it (an interrupted
//   renderer can report running with a stopped clock); the context's own clock
//   advancing past the point of interruption does.
// - any other owner ("recovery", "watchdog"): held until that owner allows it,
//   so automatic progress cannot reopen a context in the middle of recovery.
const INTERRUPTION = "interruption";
// Audio-clock progress (seconds) that proves rendering resumed.
const RESUMED_PROGRESS_S = 0.05;
const blocks = new WeakMap();
const clocks = new WeakMap();

const ownersOf = context => {
  let owners = blocks.get(context);
  if (!owners) blocks.set(context, owners = new Map());
  return owners;
};

function interrupt(context) {
  const owners = ownersOf(context);
  if (!owners.has(INTERRUPTION)) owners.set(INTERRUPTION, { time: context.currentTime });
}

export function blockAudioAttacks(context, owner = "recovery") {
  if (!context) return;
  if (owner === INTERRUPTION) interrupt(context);
  else ownersOf(context).set(owner, true);
}

// Without an owner, lifts every block (a completed recovery); with one, only
// that owner's.
export function allowAudioAttacks(context, owner) {
  if (!context) return;
  if (owner === undefined) {
    blocks.delete(context);
    clocks.delete(context);
    return;
  }
  blocks.get(context)?.delete(owner);
}

// Owners currently blocking a context (diagnostics and tests).
export function audioAttackBlocks(context) {
  return [...(blocks.get(context)?.keys() ?? [])];
}

export function audioAttackAllowed(context) {
  if (!context) return false;
  if (context.state !== "running") {
    // Initial autoplay suspension is normal; it has not interrupted playback.
    if (context.state !== "suspended" || clocks.has(context)) interrupt(context);
    return false;
  }
  const now = performance.now();
  const previous = clocks.get(context);
  if (!previous || previous.time !== context.currentTime)
    clocks.set(context, { time: context.currentTime, at: now });
  else if (Number.isFinite(context.currentTime) && now - previous.at > 250)
    interrupt(context);
  const owners = blocks.get(context);
  const interruption = owners?.get(INTERRUPTION);
  if (interruption && Number.isFinite(interruption.time) &&
      context.currentTime >= interruption.time + RESUMED_PROGRESS_S)
    owners.delete(INTERRUPTION);
  return !owners?.size;
}
