import { normalizeIntervalInput } from "../shared/ui/text-entry.js";
// SnapshotSequenceItem renders one snapshot plus its expanded structural/event rows.
// It composes the bar, tempo, repeat, and note-row subcomponents that make up
// the visible event list for a snapshot in the sequencer.

import EventsGridHeader from "./editor/events-grid-header.jsx";
import BarRow from "./editor/bar-row.jsx";
import BarlineRow from "./editor/barline-row.jsx";
import TempoRow from "./editor/tempo-row.jsx";
import RepeatRow from "./editor/repeat-row.jsx";
import EventRow from "./editor/event-row.jsx";
import { structuralEventInstanceKey, structuralEventRenderKey } from "./value-runtime.js";
import {
  effectiveManualSnapshotArticulation,
  normalizeManualSnapshotTrigger,
} from "./manual-snapshot-arpeggiation.js";
import {
  appendPersistedSequencerCrashDiagnostic,
  readSequencerDiagnosticMemory,
} from "../debug/sequencer-crash-diagnostics.js";
import {
  sequencePitchFrameSummaryParts,
  displayFrameInterval,
} from "./pitch-frame.js";

// One editable frame value. Enter or leaving the field commits a changed value;
// an invalid value is restored from the frame. Like the event fields, focus
// records the commit baseline (data-last-committed-value), which the transport
// reads to resolve a pending edit, and which stops Enter + blur committing twice.
const PitchFrameField = ({ value, label, onCommit, disabled, interval = false, inputMode = "text" }) => {
  const text = String(value ?? "");
  const commit = (target) => {
    const baseline = target.dataset.lastCommittedValue ?? text;
    if (target.value.trim() === baseline.trim()) {
      target.value = baseline;
      return;
    }
    if (onCommit(target.value)) {
      if (interval) target.value = displayFrameInterval(target.value.trim());
      target.dataset.lastCommittedValue = target.value;
    } else {
      target.value = baseline;
    }
  };
  return (
    <input
      key={text}
      inputMode={inputMode}
      type="text"
      class="sequencer-pitch-frame__input"
      onInputCapture={interval ? normalizeIntervalInput : undefined}
      defaultValue={text}
      aria-label={label}
      disabled={disabled}
      onFocus={(event) => {
        event.currentTarget.dataset.lastCommittedValue = event.currentTarget.value;
        event.currentTarget.select();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(event.currentTarget);
        } else if (event.key === "Escape") {
          event.currentTarget.value = event.currentTarget.dataset.lastCommittedValue ?? text;
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => commit(event.currentTarget)}
    />
  );
};

const SnapshotSequenceItem = ({
  snapshot,
  index,
  selectedSnapshotId,
  playingSnapshotId,
  playingSnapshotIds = [],
  manualArpeggiationMode,
  dragState,
  structure,
  rows,
  actions,
  virtualMeasure,
  pitchFrameHeader = false,
  pitchFrameExpanded = false,
  pitchFrameLocked = false,
}) => {
  const isPlaying = snapshot.id === playingSnapshotId || playingSnapshotIds.includes(snapshot.id);
  const isSelected = snapshot.id === selectedSnapshotId;
  const isDragOver = dragState.dragOverId === snapshot.id;
  const manualTrigger = normalizeManualSnapshotTrigger(snapshot.manualTrigger);
  const manualArticulation = effectiveManualSnapshotArticulation(
    manualArpeggiationMode,
    manualTrigger,
  );
  const manualArticulationEditable = manualArpeggiationMode === "per-snapshot";
  const snapshotEvents = structure.snapshotEventsById.get(snapshot.id) ?? [];
  const pitchFrameChanged = pitchFrameHeader && snapshot.pitchFrame != null;
  const recordSnapshotDrag = (dragStage, event, targetSnapshotId = null) => {
    const panel = event?.currentTarget?.closest?.(".sequencer-scroll-panel");
    appendPersistedSequencerCrashDiagnostic(
      {
        type: `snapshot-drag-${dragStage}`,
        detail: `Snapshot drag ${dragStage}`,
        context: {
          source: "sequencer",
          snapshotId: dragState.dragIdRef.current ?? snapshot.id,
          targetSnapshotId,
          snapshotIndex: index,
          captureNoteCount: snapshot.notes.length,
          dragStage,
          pointerY: event?.clientY,
          scrollTop: panel?.scrollTop,
          duplicate: event?.altKey === true,
          ...readSequencerDiagnosticMemory(),
        },
      },
      globalThis.sessionStorage,
      { immediate: true },
    );
  };
  const snapshotStructuralKeys = new Set(
    snapshotEvents
      .filter(
        (event) =>
          event.type === "bar" ||
          event.type === "tempo" ||
          event.type === "repeat-start" ||
          event.type === "repeat-end",
      )
      .map((event) => structuralEventRenderKey(event)),
  );

  return (
    <div
      class="sequencer-virtual-item"
      data-sequence-virtual-index={index}
      data-snapshot-id={snapshot.id}
      ref={(node) => virtualMeasure?.(snapshot.id, node)}
    >
      {pitchFrameChanged && (
        <details
          class="sequencer-pitch-frame"
          open={pitchFrameExpanded}
          onToggle={(event) => actions.onTogglePitchFrame?.(snapshot.id, event.currentTarget.open)}
        >
          <summary>
            {sequencePitchFrameSummaryParts(snapshot.pitchFrame).map(({ label, value }, part) => (
              <span key={label}>
                {part > 0 ? " | " : ""}
                <strong>{label}</strong> {value}
              </span>
            ))}
          </summary>
          <dl
            class="sequencer-pitch-frame__details"
            style={{
              "--frame-value-width": Math.max(
                6,
                ...[
                  snapshot.pitchFrame.referenceFrequency,
                  displayFrameInterval(snapshot.pitchFrame.referenceInterval),
                  snapshot.pitchFrame.hejiAnchorLabel,
                  displayFrameInterval(snapshot.pitchFrame.hejiAnchorInterval),
                ].map(value => String(value ?? "").length),
              ) + "ch",
            }}
          >
            <div>
              <dt>Reference Frequency</dt>
              <dd>
                <PitchFrameField
                  value={snapshot.pitchFrame.referenceFrequency}
                  inputMode="decimal"
                  label="Reference Frequency (Hz)"
                  disabled={pitchFrameLocked}
                  onCommit={(value) =>
                    actions.onEditPitchFrame?.(index, "referenceFrequency", value)
                  }
                />
                <span class="sequencer-pitch-frame__unit">Hz</span>
              </dd>
            </div>
            <div>
              <dt>Reference Ratio/Cents from 1/1</dt>
              <dd>
                <PitchFrameField
                  interval
                  value={displayFrameInterval(snapshot.pitchFrame.referenceInterval)}
                  label="Reference Ratio/Cents from 1/1"
                  disabled={pitchFrameLocked}
                  onCommit={(value) =>
                    actions.onEditPitchFrame?.(index, "referenceInterval", value)
                  }
                />
              </dd>
            </div>
            <div>
              <dt>HEJI Anchor (0¢ deviation)</dt>
              <dd>
                <PitchFrameField
                  value={snapshot.pitchFrame.hejiAnchorLabel}
                  label="HEJI Anchor spelling"
                  disabled={pitchFrameLocked}
                  onCommit={(value) => actions.onEditPitchFrame?.(index, "hejiAnchorLabel", value)}
                />
              </dd>
            </div>
            <div>
              <dt>HEJI Anchor Ratio/Cents from 1/1</dt>
              <dd>
                <PitchFrameField
                  interval
                  value={displayFrameInterval(snapshot.pitchFrame.hejiAnchorInterval)}
                  label="HEJI Anchor Ratio/Cents from 1/1"
                  disabled={pitchFrameLocked}
                  onCommit={(value) =>
                    actions.onEditPitchFrame?.(index, "hejiAnchorInterval", value)
                  }
                />
              </dd>
            </div>
          </dl>
        </details>
      )}
      <div
        ref={(node) => {
          if (node) dragState.snapshotRowRefs.current.set(snapshot.id, node);
          else dragState.snapshotRowRefs.current.delete(snapshot.id);
        }}
        class={`sequencer-item${isSelected ? " sequencer-item--selected" : ""}${isDragOver ? " sequencer-item--drop-target" : ""}${isDragOver && dragState.dragOverSide === "before" ? " sequencer-item--drop-target-before" : ""}${isDragOver && dragState.dragOverSide === "after" ? " sequencer-item--drop-target-after" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
          if (dragState.eventDragRef.current != null) {
            dragState.setDragOverId(snapshot.id);
            return;
          }
          if (dragState.barDragIdRef.current != null) return;
          dragState.setDragOverId(snapshot.id);
          dragState.setDragOverSide(actions.resolveDropSide(e));
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (dragState.eventDragRef.current != null) {
            dragState.setDragOverId(snapshot.id);
            return;
          }
          if (dragState.barDragIdRef.current != null) return;
          dragState.setDragOverId(snapshot.id);
          dragState.setDragOverSide(actions.resolveDropSide(e));
        }}
        onDragLeave={() => {
          if (dragState.barDragIdRef.current != null) return;
          dragState.setDragOverId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragState.eventDragRef.current != null) {
            const draggedEvent = dragState.eventDragRef.current;
            if (e.altKey) {
              actions.duplicateEventNoteToSnapshot(
                draggedEvent.snapshotId,
                draggedEvent,
                snapshot.id,
                draggedEvent.kind,
              );
            } else {
              actions.moveEventNoteToSnapshot(
                draggedEvent.snapshotId,
                draggedEvent,
                snapshot.id,
                draggedEvent.kind,
              );
            }
            dragState.setDragOverId(null);
            dragState.setDraggedEventId(null);
            dragState.eventDragRef.current = null;
            dragState.settleDragRendering?.();
            return;
          }
          if (dragState.barDragIdRef.current != null) {
            dragState.onMoveBar?.(dragState.barDragIdRef.current, index + 1);
            dragState.setDraggedBarId(null);
            dragState.barDragIdRef.current = null;
            dragState.settleDragRendering?.();
            return;
          }
          dragState.stopSnapshotDragAutoscroll?.();
          recordSnapshotDrag("drop", e, snapshot.id);
          dragState.setDragOverId(null);
          dragState.setDraggedId(null);
          const side = actions.resolveDropSide(e);
          if (dragState.dragIdRef.current !== null && dragState.dragIdRef.current !== snapshot.id) {
            if (e.altKey)
              actions.onDuplicateSnapshot?.(dragState.dragIdRef.current, snapshot.id, side);
            else actions.onMoveSnapshot(dragState.dragIdRef.current, snapshot.id, side);
          }
          dragState.dragIdRef.current = null;
          dragState.settleDragRendering?.();
        }}
        onDragEnd={() => {
          recordSnapshotDrag("end", null);
          dragState.stopSnapshotDragAutoscroll?.();
          dragState.setDragOverId(null);
          dragState.setDraggedId(null);
          dragState.setDraggedEventId(null);
          dragState.dragIdRef.current = null;
          dragState.eventDragRef.current = null;
          dragState.settleDragRendering?.();
        }}
      >
        <div
          class={`sequencer-row${isSelected ? " sequencer-row--selected" : ""}`}
          onClick={() => {
            actions.onSnapshotRowClick?.(snapshot.id, isSelected);
          }}
        >
          <span class="sequencer-row__delete-cell">
            {isSelected && (
              <button
                type="button"
                class="sequencer-gutter__delete"
                aria-label={`delete snapshot ${index + 1}`}
                title={`Delete snapshot ${index + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onDeleteSnapshot(snapshot.id);
                }}
              >
                <span class="sequencer-gutter__delete-glyph" aria-hidden="true">
                  ×
                </span>
              </button>
            )}
          </span>
          <span
            class={`sequencer-gutter${isSelected ? " sequencer-gutter--selected" : ""}${dragState.draggedId === snapshot.id ? " sequencer-gutter--dragging" : ""}`}
            draggable="true"
            title="Drag to reorder this chord"
            onDragStart={(e) => {
              dragState.dragIdRef.current = snapshot.id;
              dragState.setDraggedId(snapshot.id);
              e.dataTransfer.effectAllowed = "copyMove";
              recordSnapshotDrag("start", e);
            }}
            onDragEnd={() => {
              dragState.stopSnapshotDragAutoscroll?.();
              dragState.setDragOverId(null);
              dragState.setDraggedId(null);
              dragState.dragIdRef.current = null;
              dragState.settleDragRendering?.();
            }}
          >
            <span class="sequencer-gutter__number">{index + 1}</span>
          </span>
          <span class="sequencer-row__count sequencer-cell">
            {snapshot.notes.length} note{snapshot.notes.length !== 1 ? "s" : ""}
          </span>
          <button
            type="button"
            class={`sequencer-row__articulation${manualArticulation === "arpeggiate" ? " sequencer-row__articulation--arp" : " sequencer-row__articulation--chord"}`}
            aria-label={`${manualArticulation === "arpeggiate" ? "arpeggiate" : "chord"} snapshot ${index + 1}`}
            aria-pressed={manualArticulation === "arpeggiate"}
            disabled={!manualArticulationEditable}
            title={
              manualArticulationEditable
                ? "Choose whether this snapshot is triggered as a chord or arpeggio"
                : `Controlled by the ${manualArpeggiationMode === "all" ? "All Snapshots" : "Off"} arpeggiation mode`
            }
            onClick={(e) => {
              e.stopPropagation();
              actions.onUpdateSnapshot(snapshot.id, {
                manualTrigger: {
                  ...manualTrigger,
                  articulation: manualArticulation === "arpeggiate" ? "chord" : "arpeggiate",
                },
              });
            }}
          >
            {manualArticulation === "arpeggiate" ? "arp" : "chord"}
          </button>
          <input
            type="text"
            class="sequencer-row__description sequencer-cell"
            value={snapshot.description ?? ""}
            aria-label={`snapshot ${index + 1} description`}
            onClick={(e) => {
              e.stopPropagation();
              actions.onSelectSnapshot(snapshot.id);
            }}
            onInput={(e) =>
              actions.onUpdateSnapshot(snapshot.id, { description: e.currentTarget.value })
            }
          />
          <button
            type="button"
            class="sequencer-row__reset preset-refresh-btn"
            aria-label={`reset snapshot ${index + 1} description`}
            title="Reset description to current auto-generated label"
            onClick={(e) => {
              e.stopPropagation();
              actions.onResetSnapshotDescription(snapshot.id);
            }}
          >
            <span class="refresh-glyph preset-refresh-glyph" aria-hidden="true">
              ⟳
            </span>
          </button>
          <span class="sequencer-row__actions">
            <button
              type="button"
              class="snapshot-play-btn"
              title="Play snapshot"
              aria-label={`play snapshot ${index + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                actions.onPlaySnapshot(snapshot.id);
              }}
            >
              <span className="snapshot-play-glyph snapshot-play-glyph--play" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="snapshot-play-btn snapshot-stop-btn"
              title="Stop snapshot"
              aria-label={`stop snapshot ${index + 1}`}
              disabled={!isPlaying}
              onClick={(e) => {
                e.stopPropagation();
                actions.onStopSnapshot?.(snapshot.id);
              }}
            >
              <span class="snapshot-stop-glyph" aria-hidden="true" />
            </button>
          </span>
        </div>

          <div class="sequencer-item__groups">
            <div
              class={`sequencer-events-grid sequencer-events-grid--pane-${rows.eventPane}`}
              role="table"
              aria-label={`snapshot ${index + 1} events`}
            >
              <EventsGridHeader eventPane={rows.eventPane} onTogglePane={rows.setEventPane} />
              <div class="sequencer-events-grid__body">
                {snapshotEvents.map((event) =>
                  event.type === "bar" ||
                  event.type === "tempo" ||
                  event.type === "barline" ||
                  event.type === "repeat-start" ||
                  event.type === "repeat-end" ? (
                    <div
                      key={
                        event.type === "barline" ? event.eventId : structuralEventInstanceKey(event)
                      }
                      ref={(node) => {
                        const structuralKey = structuralEventRenderKey(event);
                        if (event.type === "bar") {
                          if (node) structure.barRowRefs.current.set(event.barId ?? event.id, node);
                          else structure.barRowRefs.current.delete(event.barId ?? event.id);
                        }
                        if (structuralKey != null) {
                          if (node) structure.barRowRefs.current.set(structuralKey, node);
                          else structure.barRowRefs.current.delete(structuralKey);
                        }
                      }}
                      class="sequencer-item sequencer-item--bar"
                      data-sequence-structural-key={structuralEventRenderKey(event)}
                    >
                      {event.type === "bar" ? (
                        <BarRow
                          bar={event}
                          barNumberById={structure.barNumberById}
                          dnd={rows.barRowDnd}
                          editing={rows.barRowEditing}
                        />
                      ) : event.type === "repeat-start" || event.type === "repeat-end" ? (
                        <RepeatRow
                          repeat={event}
                          timing={rows.repeatRowTiming}
                          editing={rows.repeatRowEditing}
                        />
                      ) : event.type === "barline" ? (
                        <BarlineRow />
                      ) : (
                        <TempoRow
                          tempo={event}
                          timing={rows.tempoRowTiming}
                          editing={rows.tempoRowEditing}
                        />
                      )}
                    </div>
                  ) : (
                    <EventRow
                      snapshot={snapshot}
                      snapshotIndex={index}
                      event={event}
                      view={rows.eventRowView}
                      drafts={rows.eventRowDrafts}
                      drag={rows.eventRowDrag}
                      editing={rows.eventRowEditing}
                      transport={rows.eventRowTransport}
                    />
                  ),
                )}
              </div>
            </div>
          </div>
      </div>
      {(structure.structuralMarkersByDisplayBucket.get(index) ?? [])
        .filter(
          (marker) => !snapshotStructuralKeys.has(structuralEventRenderKey(marker)),
        )
        .map((marker) => (
          <div
            key={structuralEventInstanceKey(marker)}
            ref={(node) => {
              const structuralKey = structuralEventRenderKey(marker);
              if (marker.structuralType === "bar") {
                if (node) structure.barRowRefs.current.set(marker.id, node);
                else structure.barRowRefs.current.delete(marker.id);
              }
              if (structuralKey != null) {
                if (node) structure.barRowRefs.current.set(structuralKey, node);
                else structure.barRowRefs.current.delete(structuralKey);
              }
            }}
            class="sequencer-item sequencer-item--bar"
            data-sequence-structural-key={structuralEventRenderKey(marker)}
          >
            {marker.structuralType === "bar" ? (
              <BarRow
                bar={marker}
                barNumberById={structure.barNumberById}
                dnd={rows.barRowDnd}
                editing={rows.barRowEditing}
              />
            ) : marker.structuralType === "repeat-start" ||
              marker.structuralType === "repeat-end" ? (
              <RepeatRow
                repeat={marker}
                timing={rows.repeatRowTiming}
                editing={rows.repeatRowEditing}
              />
            ) : (
              <TempoRow
                tempo={marker}
                timing={rows.tempoRowTiming}
                editing={rows.tempoRowEditing}
              />
            )}
          </div>
        ))}
    </div>
  );
};

export default SnapshotSequenceItem;
