// A stable, readable name for one MIDI output engine, used in failure reports.
// An engine and the notes it creates carry the same name, so one failing
// output is reported once, and two failing outputs are told apart.
export function midiOutputDiagnosticId(family, port, channels) {
  const portName = port?.name || port?.id || "unnamed port";
  return `${family} on ${portName}, channel ${channels}`;
}
