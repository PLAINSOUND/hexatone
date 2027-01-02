import { describe, expect, it, vi } from "vitest";
import {
  buildLinnstrumentColorArray,
  buildLumatoneBlankLayoutEntries,
  buildLumatoneBypassLayoutEntries,
  buildLumatoneColorEntries,
  buildLumatoneLayoutAndColourEntries,
  sendLumatoneBlankLayout,
  sendLumatoneLayout,
  sendLumatoneLayoutAndColours,
  updateColors,
  cancelColorPreview,
} from "./keys-controller-leds.js";

describe("updateColors", () => {
  const makeCtx = (controllerId, settings = {}) => {
    const ctx = {
      settings: {
        note_colors: ["#aaaaaa", "#bbbbbb", "#cccccc"],
        spectrum_colors: false,
        fundamental_color: "ffffff",
        equivSteps: 3,
        lumatone_led_sync: true,
        exquis_led_sync: true,
        linnstrument_led_sync: true,
        midiin_controller_override: "auto",
        midi_passthrough: false,
        ...settings,
      },
      controller: { id: controllerId },
      controllerMap: new Map([["1.0", { x: 0 }], ["1.1", { x: 1 }], ["1.2", { x: 2 }], ["2.0", { x: 1 }]]),
      inputRuntime: {},
      _modulatedControllerCoords: (coords) => coords,
      hexCoordsToCents: ({ x }) => [x * 400, x, x, 0],
      _getLumatoneHexColor: ({ x }) => ctx.settings.note_colors[x],
      _getScreenHexColor: (_cents, degree) => ctx.settings.note_colors[degree],
      _buildLumatoneColorEntries: (degree) => buildLumatoneColorEntries.call(ctx, degree),
      _buildExquisColorArray: () => [...ctx.settings.note_colors],
      _buildLinnstrumentColorArray: () => buildLinnstrumentColorArray.call(ctx),
      lumatoneLEDs: { sendAll: vi.fn(), updateDegree: vi.fn() },
      exquisLEDs: { sendColors: vi.fn(), updateColors: vi.fn() },
      linnstrumentLEDs: { sendPaletteValues: vi.fn(), updatePaletteValues: vi.fn() },
      scheduleGridRedraw: vi.fn(),
      scheduleColorPreviewRedraw: vi.fn(),
    };
    return ctx;
  };
  const preview = (ctx, degree, hex) => {
    const note_colors = [...ctx.settings.note_colors];
    note_colors[degree] = hex;
    updateColors.call(ctx, { note_colors, spectrum_colors: false, fundamental_color: "ffffff" },
      { preview: true, degreeIndex: degree });
  };
  const driverCalls = (ctx) => [ctx.lumatoneLEDs, ctx.exquisLEDs, ctx.linnstrumentLEDs]
    .flatMap((driver) => Object.values(driver)).reduce((sum, fn) => sum + fn.mock.calls.length, 0);

  it("sends only the edited degree's keys to the Lumatone, and its saved colour on cancel", () => {
    const ctx = makeCtx("lumatone");
    preview(ctx, 1, "#123456");
    expect(ctx.scheduleColorPreviewRedraw).toHaveBeenCalledWith(1);
    expect(ctx.scheduleGridRedraw).not.toHaveBeenCalled();
    expect(ctx.lumatoneLEDs.sendAll).not.toHaveBeenCalled();
    expect(ctx.lumatoneLEDs.updateDegree).toHaveBeenLastCalledWith([
      { board: 1, key: 1, hexColor: "#123456" },
      { board: 2, key: 0, hexColor: "#123456" },
    ], { first: true });
    cancelColorPreview.call(ctx, 1);
    expect(ctx.lumatoneLEDs.updateDegree.mock.lastCall[0].map((entry) => entry.hexColor))
      .toEqual(["#bbbbbb", "#bbbbbb"]);
    expect(driverCalls(ctx)).toBe(2);
  });

  it("keeps filtered Lumatone keys dark during an edit", () => {
    const ctx = makeCtx("lumatone", { lumatone_degree_filter_dark: true });
    preview(ctx, 1, "#123456");
    expect(ctx.lumatoneLEDs.updateDegree.mock.lastCall[0].map((entry) => entry.hexColor))
      .toEqual(["#000000", "#000000"]);
  });

  it("sends an edit to the Exquis and LinnStrument as changed pads only", () => {
    const exquis = makeCtx("exquis");
    preview(exquis, 1, "#123456");
    expect(exquis.exquisLEDs.updateColors).toHaveBeenCalledWith(["#aaaaaa", "#123456", "#cccccc"]);
    expect(driverCalls(exquis)).toBe(1);
    const linnstrument = makeCtx("linnstrument");
    preview(linnstrument, 1, "#123456");
    expect(linnstrument.linnstrumentLEDs.updatePaletteValues).toHaveBeenCalledOnce();
    expect(driverCalls(linnstrument)).toBe(1);
  });

  it("leaves the controllers alone during an edit with automatic sending or 2D mode off", () => {
    for (const id of ["lumatone", "exquis", "linnstrument"]) {
      for (const settings of [{ [`${id}_led_sync`]: false }, { midi_passthrough: true }]) {
        const ctx = makeCtx(id, settings);
        preview(ctx, 1, "#123456");
        expect(ctx.settings.note_colors[1]).toBe("#123456");
        expect(driverCalls(ctx)).toBe(0);
      }
    }
  });
});

describe("cancelColorPreview", () => {
  const makeCtx = () => ({
    settings: { note_colors: ["aaaaaa", "bbbbbb", "cccccc"], spectrum_colors: false, fundamental_color: "ffffff" },
    inputRuntime: {},
    scheduleGridRedraw: vi.fn(),
    scheduleColorPreviewRedraw: vi.fn(),
  });
  const preview = (ctx, degree, hex) => {
    const note_colors = [...ctx.settings.note_colors];
    note_colors[degree] = hex;
    updateColors.call(ctx, { note_colors, spectrum_colors: false, fundamental_color: "ffffff" },
      { preview: true, degreeIndex: degree });
  };

  it("puts back the committed colour of one previewed degree and keeps the others", () => {
    const ctx = makeCtx();
    preview(ctx, 1, "111111");
    preview(ctx, 2, "222222");
    cancelColorPreview.call(ctx, 1);
    expect(ctx.settings.note_colors).toEqual(["aaaaaa", "bbbbbb", "222222"]);
    expect(ctx.scheduleColorPreviewRedraw).toHaveBeenLastCalledWith(1);
    cancelColorPreview.call(ctx, 2);
    expect(ctx.settings.note_colors).toEqual(["aaaaaa", "bbbbbb", "cccccc"]);
  });

  it("keeps another degree's unsaved preview when a second degree is previewed", () => {
    const ctx = makeCtx();
    preview(ctx, 1, "111111");
    // The editor builds each preview from the saved palette.
    updateColors.call(ctx, { note_colors: ["aaaaaa", "bbbbbb", "222222"], spectrum_colors: false,
      fundamental_color: "ffffff" }, { preview: true, degreeIndex: 2 });
    expect(ctx.settings.note_colors).toEqual(["aaaaaa", "111111", "222222"]);
    cancelColorPreview.call(ctx, 2);
    expect(ctx.settings.note_colors).toEqual(["aaaaaa", "111111", "cccccc"]);
  });

  it("does nothing for a degree without a preview, or after the colours were committed", () => {
    const ctx = makeCtx();
    cancelColorPreview.call(ctx, 1);
    expect(ctx.scheduleColorPreviewRedraw).not.toHaveBeenCalled();
    preview(ctx, 1, "111111");
    updateColors.call(ctx, { note_colors: ["aaaaaa", "111111", "cccccc"], spectrum_colors: false, fundamental_color: "ffffff" });
    ctx.scheduleColorPreviewRedraw.mockClear();
    cancelColorPreview.call(ctx, 1);
    expect(ctx.settings.note_colors).toEqual(["aaaaaa", "111111", "cccccc"]);
    expect(ctx.scheduleColorPreviewRedraw).not.toHaveBeenCalled();
  });
});

describe("buildLinnstrumentColorArray", () => {
  it("colors degree 0 red on LinnStrument", () => {
    const values = buildLinnstrumentColorArray.call({
      settings: { center_degree: 9 },
      controllerMap: new Map([
        ["1.1", { x: 0, y: 0 }],
        ["1.2", { x: 1, y: 0 }],
      ]),
      hexCoordsToCents(coords) {
        return [0, coords.x === 0 ? 0 : 9];
      },
      _getScreenHexColor() {
        return "#ffffff";
      },
    });

    expect(values[0]).toBe(1);
    expect(values[1]).toBe(8);
  });
});

describe("buildLumatoneColorEntries", () => {
  it("blanks degrees outside the active Lumatone filter", () => {
    const entries = buildLumatoneColorEntries.call({
      settings: {
        degree_filter_mode: "filter",
        degree_filter: "0,7",
      },
      controllerMap: new Map([
        ["3.10", { x: 0, y: 0 }],
        ["3.11", { x: 1, y: 0 }],
        ["3.12", { x: 2, y: 0 }],
      ]),
      hexCoordsToCents(coords) {
        return [coords.x * 100, coords.x === 0 ? 0 : coords.x === 1 ? 4 : 7];
      },
      _getLumatoneHexColor(coords) {
        return coords.x === 1 ? "#123456" : "#abcdef";
      },
    });

    expect(entries).toEqual([
      { board: 3, key: 10, hexColor: "#abcdef" },
      { board: 3, key: 11, hexColor: "#000000" },
      { board: 3, key: 12, hexColor: "#abcdef" },
    ]);
  });

  it("blanks every key in All Keys Dark mode", () => {
    const entries = buildLumatoneColorEntries.call({
      settings: {
        lumatone_degree_filter_dark: true,
      },
      controllerMap: new Map([
        ["3.10", { x: 0, y: 0 }],
        ["3.11", { x: 1, y: 0 }],
      ]),
      hexCoordsToCents(coords) {
        return [coords.x * 100, coords.x];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(entries).toEqual([
      { board: 3, key: 10, hexColor: "#000000" },
      { board: 3, key: 11, hexColor: "#000000" },
    ]);
  });
});

describe("buildLumatoneBypassLayoutEntries", () => {
  it("maps the current 2D anchor key to MIDI note 60 on channel 4", () => {
    const payload = buildLumatoneBypassLayoutEntries.call({
      settings: {
        center_degree: 0,
        equivSteps: 12,
      },
      controllerMap: new Map([["3.26", { x: 0, y: 0 }]]),
      hexCoordsToCents() {
        return [0, 0, 0];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(payload.entries).toEqual([
      { board: 3, key: 26, note: 60, channel: 3, keyType: 0x01, hexColor: "#abcdef" },
    ]);
    expect(payload.exactCount).toBe(1);
    expect(payload.disabledCount).toBe(0);
  });

  it("prefers channel 4 and nearby channels while spilling by equave when needed", () => {
    const payload = buildLumatoneBypassLayoutEntries.call({
      settings: {
        center_degree: 0,
        equivSteps: 12,
      },
      controllerMap: new Map([
        ["3.26", { x: 0, y: 0 }],
        ["3.27", { x: 1, y: 0 }],
        ["3.28", { x: 2, y: 0 }],
      ]),
      hexCoordsToCents(coords) {
        return [0, 0, coords.x === 0 ? 0 : coords.x === 1 ? 12 : 24];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(payload.entries).toEqual([
      { board: 3, key: 26, note: 60, channel: 3, keyType: 0x01, hexColor: "#abcdef" },
      { board: 3, key: 27, note: 72, channel: 3, keyType: 0x01, hexColor: "#abcdef" },
      { board: 3, key: 28, note: 84, channel: 3, keyType: 0x01, hexColor: "#abcdef" },
    ]);
    expect(payload.exactCount).toBe(3);
  });

  it("shifts assigned channels when the Lumatone bypass anchor channel changes, without changing note numbers", () => {
    const payload = buildLumatoneBypassLayoutEntries.call({
      settings: {
        center_degree: 0,
        equivSteps: 12,
        midiin_anchor_channel: 5,
      },
      controllerMap: new Map([
        ["3.26", { x: 0, y: 0 }],
        ["3.27", { x: 1, y: 0 }],
      ]),
      hexCoordsToCents(coords) {
        return [0, 0, coords.x === 0 ? 0 : 12];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(payload.entries).toEqual([
      { board: 3, key: 26, note: 60, channel: 4, keyType: 0x01, hexColor: "#abcdef" },
      { board: 3, key: 27, note: 72, channel: 4, keyType: 0x01, hexColor: "#abcdef" },
    ]);
  });

  it("disables keys when no exact bypass note fits in MIDI range", () => {
    const payload = buildLumatoneBypassLayoutEntries.call({
      settings: {
        center_degree: 0,
        equivSteps: 12,
      },
      controllerMap: new Map([["3.26", { x: 0, y: 0 }]]),
      hexCoordsToCents() {
        return [0, 0, 300];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(payload.entries[0]).toMatchObject({
      board: 3,
      key: 26,
      note: 0,
      channel: 0,
      keyType: 0x10,
      hexColor: "#000000",
    });
    expect(payload.exactCount).toBe(0);
    expect(payload.disabledCount).toBe(1);
  });

  it("rebuilds a temporary 2D controller map when bypass mode has no live controllerMap", () => {
    const payload = buildLumatoneBypassLayoutEntries.call({
      settings: {
        midi_passthrough: true,
        midiin_anchor_note: 60,
        midiin_anchor_channel: 4,
        lumatone_anchor_note: 32,
        lumatone_anchor_channel: 2,
        center_degree: 0,
        equivSteps: 12,
      },
      controller: {
        id: "lumatone",
        anchorDefault: 26,
        anchorChannelDefault: 3,
        modes: {
          layout2d: {
            defaultPrefs: {
              anchorNote: 26,
              anchorChannel: 3,
              midi_passthrough: false,
              midiin_mapping_target: "hex_layout",
            },
          },
          bypass: {
            defaultPrefs: {
              anchorNote: 60,
              anchorChannel: 4,
              midi_passthrough: true,
              midiin_mapping_target: "hex_layout",
            },
          },
        },
        resolveMode: (settings = {}) => (settings.midi_passthrough ? "bypass" : "layout2d"),
      },
      controllerMap: null,
      _buildControllerMapForSettings(nextSettings) {
        expect(nextSettings.midi_passthrough).toBe(false);
        expect(nextSettings.midiin_anchor_note).toBe(32);
        expect(nextSettings.midiin_anchor_channel).toBe(2);
        return new Map([["2.32", { x: 0, y: 0 }]]);
      },
      hexCoordsToCents() {
        return [0, 0, 0];
      },
      _getLumatoneHexColor() {
        return "#abcdef";
      },
    });

    expect(payload.entries).toEqual([
      { board: 2, key: 32, note: 60, channel: 3, keyType: 0x01, hexColor: "#abcdef" },
    ]);
    expect(payload.exactCount).toBe(1);
    expect(payload.disabledCount).toBe(0);
  });
});

describe("sendLumatoneLayout", () => {
  it("builds the complete dark five-board layout without a Keys instance", () => {
    const entries = buildLumatoneBlankLayoutEntries();

    expect(entries).toHaveLength(280);
    expect(entries[0]).toEqual({
      board: 1,
      key: 0,
      note: 0,
      channel: 0,
      keyType: 0x01,
      hexColor: "#000000",
    });
    expect(entries[279]).toEqual({
      board: 5,
      key: 55,
      note: 55,
      channel: 4,
      keyType: 0x01,
      hexColor: "#000000",
    });
  });

  it("sends the blank layout directly through the persistent Lumatone driver", () => {
    const leds = { sendLayout: vi.fn() };

    expect(sendLumatoneBlankLayout(leds)).toBe(true);

    expect(leds.sendLayout).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ board: 1, key: 0, hexColor: "#000000" })]),
      [{ cmd: 0x0e, board: 0, value: 1 }],
    );
  });

  it("re-enables every key as note on/off when sending the blank 2D layout", () => {
    const sendLayout = (...args) => {
      sendLayout.calls.push(args);
    };
    sendLayout.calls = [];

    sendLumatoneLayout.call({
      lumatoneLEDs: { sendLayout },
    });

    const [entries, preamble] = sendLayout.calls[0];
    expect(entries).toHaveLength(280);
    expect(entries[0]).toMatchObject({
      board: 1,
      key: 0,
      note: 0,
      channel: 0,
      keyType: 0x01,
      hexColor: "#000000",
    });
    expect(preamble).toEqual([{ cmd: 0x0e, board: 0, value: 1 }]);
  });
});

describe("sendLumatoneLayoutAndColours", () => {
  it("combines the standard 2D note/channel map with current geometry colours", () => {
    const context = {
      controllerMap: new Map([["3.26", { x: 0, y: 0 }]]),
      settings: {},
      hexCoordsToCents: () => [0, 0, 0],
      _getLumatoneHexColor: () => "#abcdef",
    };

    const entries = buildLumatoneLayoutAndColourEntries.call(context);
    expect(entries).toHaveLength(280);
    expect(entries.find(({ board, key }) => board === 3 && key === 26)).toEqual({
      board: 3,
      key: 26,
      note: 26,
      channel: 2,
      keyType: 0x01,
      hexColor: "#abcdef",
    });
    expect(entries.find(({ board, key }) => board === 3 && key === 25).hexColor).toBe("#000000");
  });

  it("sends the complete 2D layout and colours through the Lumatone driver", () => {
    const sendLayout = vi.fn();
    const result = sendLumatoneLayoutAndColours.call({
      lumatoneLEDs: { sendLayout },
      controllerMap: new Map([["1.0", { x: 0, y: 0 }]]),
      settings: {},
      hexCoordsToCents: () => [0, 0, 0],
      _getLumatoneHexColor: () => "#abcdef",
    });

    expect(result).toBe(true);
    expect(sendLayout).toHaveBeenCalledWith(expect.any(Array), [
      { cmd: 0x0e, board: 0, value: 1 },
    ]);
    expect(sendLayout.mock.calls[0][0]).toHaveLength(280);
  });
});
