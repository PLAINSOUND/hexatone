// One editable scale degree (1..n-1) of the Scale Table.
//
// The table passes plain per-row values and one stable `actions` object whose
// methods call the table's latest handlers. A row therefore renders again only
// when something it shows changes: typing a note name, dragging a TuneCell or
// lighting a sounding degree updates that row, not all of them.

import { Component } from "preact";
import { useMemo } from "preact/hooks";
import PropTypes from "prop-types";
import ScalaInput from "../scala-input.js";
import ColorCell from "./color-cell.js";
import FrequencyInput from "../../../shared/tuning/frequency-input.js";
import TuneCell from "./tune-cell.js";

const ScaleDegreeRowContent = ({
  degree,
  scaleText,
  scaleStr,
  rowClass,
  gutterClass,
  live,
  selected,
  committedInterval,
  committedCents,
  frequency,
  deviationCents,
  comparing,
  liveModulated,
  liveMixed,
  isHeji,
  hejiName,
  hejiTitle,
  name,
  draftName,
  color,
  suggestedColor,
  suggestedLabel,
  colorsDisabled,
  resetVersion,
  degreePreview,
  workspace,
  tuneSettings,
  searchPrefs,
  keysRef,
  referenceDegree,
  fundamental,
  retuningMode,
  hejiAnchorLabelEff,
  hejiAnchorRatioEff,
  actions,
}) => {
  const index = degree - 1;
  const previewState = useMemo(
    () => ({ degreePreviews: degreePreview ? { [degree]: degreePreview } : {} }),
    [degree, degreePreview],
  );
  const tuneHandlers = useMemo(
    () => ({
      onChange: (newStr) => actions.tuneChange(index, newStr),
      onFundamentalChange: (newFreq, newStr) =>
        actions.tuneFundamentalChange(index, newFreq, newStr),
      onPreviewChange: (update) => actions.previewChange(update),
      frequencyAtDegree: (degreeIndex) => actions.frequencyAtDegree(degreeIndex),
    }),
    [actions, index],
  );

  return (
    <tr
      class={rowClass || undefined}
      onDragOver={(e) => actions.rowDragOver(e, degree)}
      onDragEnter={(e) => actions.rowDragOver(e, degree)}
      onDrop={(e) => actions.rowDrop(e, degree)}
    >
      <td class="scale-data-col">
        <div class="scale-degree-cell">
          <span
            class={gutterClass}
            aria-label={`scale degree gutter ${degree}`}
            draggable="true"
            title="Drag to reorder this scale degree"
            onClick={() => actions.gutterClick(degree)}
            onDragStart={(e) => actions.gutterDragStart(e, degree)}
            onDragEnd={() => actions.gutterDragEnd()}
          >
            {live ? <span class="degree-gutter__live-led" aria-hidden="true" /> : null}
            {selected && (
              <button
                type="button"
                class="degree-gutter__delete"
                aria-label={`delete scale degree ${degree}`}
                title={`Delete scale degree ${degree}`}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.deleteDegree(degree);
                }}
              >
                <span class="degree-gutter__delete-glyph" aria-hidden="true">
                  ×
                </span>
              </button>
            )}
            <span class="degree-gutter__number">{degree}</span>
          </span>
          <div class="freq-cell">
            <ScalaInput
              context="degree"
              commitNegative
              name={`scale${index}`}
              value={scaleText}
              onChange={(str) => actions.scaleCommit(index, str, degree)}
              showCents={!String(scaleText).includes(".")}
              aria-label={`pitch value ${index}`}
            />
            <TuneCell
              scaleStr={scaleStr}
              degree={degree}
              committedInterval={committedInterval}
              committedCents={committedCents}
              workspace={workspace}
              settings={tuneSettings}
              frequencyAtDegree={tuneHandlers.frequencyAtDegree}
              searchPrefs={searchPrefs}
              keysRef={keysRef}
              reference_degree={referenceDegree}
              fundamental={fundamental}
              retuning_mode={retuningMode}
              previewState={previewState}
              onPreviewChange={tuneHandlers.onPreviewChange}
              resetVersion={resetVersion}
              hejiAnchorLabelEff={hejiAnchorLabelEff}
              hejiAnchorRatioEff={hejiAnchorRatioEff}
              onChange={tuneHandlers.onChange}
              onFundamentalChange={tuneHandlers.onFundamentalChange}
            />
          </div>
        </div>
      </td>
      <td class="scale-frequency-col">
        <FrequencyInput
          ariaLabel={`pitch frequency ${degree}`}
          value={frequency}
          onCommit={(value) => actions.commitFrequency(degree, value)}
          deviationCents={deviationCents}
          comparing={comparing}
          liveModulated={liveModulated}
        />
      </td>
      <td class="scale-name-col">
        {isHeji ? (
          <input
            key={`heji-name-${degree}-${hejiName}`}
            type="text"
            class={`heji-name-cell heji-name-input${liveModulated ? " heji-name-cell--modulated" : ""}${liveMixed ? " heji-name-cell--mixed" : ""}`}
            defaultValue={hejiName}
            title={hejiTitle}
            aria-label={`heji pitch name ${degree}`}
            onBlur={(e) => actions.commitHejiName(degree, e.currentTarget.value)}
          />
        ) : (
          <input
            id="centered"
            type="text"
            name={`name${degree}`}
            value={draftName ?? name}
            onInput={(e) => actions.nameInput(e)}
            onBlur={(e) => actions.commitName(`name${degree}`, e.currentTarget.value)}
            aria-label={`pitch name ${degree}`}
          />
        )}
      </td>
      <td class="scale-color-col">
        <ColorCell
          name={`color${degree}`}
          value={color}
          disabled={colorsDisabled}
          onChange={(e) => actions.colorChange(e)}
          suggestedColor={suggestedColor}
          suggestedLabel={suggestedLabel}
          onPreviewColor={(previewHex) => actions.previewColor(degree, previewHex)}
          onCancelPreview={() => actions.cancelColorPreview(degree)}
        />
      </td>
    </tr>
  );
};

// Shallow comparison: every prop is a plain value or a reference the table
// keeps stable while it does not change.
export default class ScaleDegreeRow extends Component {
  shouldComponentUpdate(nextProps) {
    const keys = Object.keys(nextProps);
    return (
      keys.length !== Object.keys(this.props).length ||
      keys.some((key) => !Object.is(nextProps[key], this.props[key]))
    );
  }
  render() {
    return <ScaleDegreeRowContent {...this.props} />;
  }
}

ScaleDegreeRowContent.propTypes = {
  degree: PropTypes.number.isRequired,
  actions: PropTypes.object.isRequired,
};
