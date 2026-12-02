// SF2 tables use little-endian offsets. Read chunk headers and small preset
// tables separately so browsing a local bank never reads its sample payload.
const decoder = new TextDecoder("latin1");
const view = data => new DataView(data.buffer, data.byteOffset, data.byteLength);
const u16 = (data, pos) => view(data).getUint16(pos, true);
const u32 = (data, pos) => view(data).getUint32(pos, true);
const put16 = (data, pos, value) => view(data).setUint16(pos, value, true);
const put32 = (data, pos, value) => view(data).setUint32(pos, value, true);
const text = data => decoder.decode(data).split("\0")[0];
const read = async blob => new Uint8Array(await blob.arrayBuffer());
function check(ok) { if (!ok) throw new Error("Invalid SoundFont preset or sample table."); }

async function chunks(blob) {
  const result = Object.create(null);
  for (let pos = 0; pos < blob.size;) {
    const header = await read(blob.slice(pos, pos + 8));
    check(header.length === 8);
    const size = u32(header, 4);
    const end = pos + 8 + size;
    check(end <= blob.size);
    const id = text(header.subarray(0, 4));
    if (id === "LIST") result[text(await read(blob.slice(pos + 8, pos + 12)))] = blob.slice(pos + 12, end);
    else result[id] = blob.slice(pos + 8, end);
    pos = end + size % 2;
  }
  return result;
}
const widths = { phdr: 38, pbag: 4, pmod: 10, pgen: 4, inst: 22, ibag: 4, imod: 10, igen: 4, shdr: 46 };
export async function inspectPresetFile(file) {
  const header = await read(file.slice(0, 12));
  check(header.length === 12 && text(header.subarray(0, 4)) === "RIFF" && text(header.subarray(8)) === "sfbk");
  check(8 + u32(header, 4) <= file.size);
  const lists = await chunks(file.slice(12, 8 + u32(header, 4)));
  check(lists.pdta && lists.sdta && lists.INFO);
  const tables = await chunks(lists.pdta);
  for (const [id, width] of Object.entries(widths))
    check(tables[id]?.size >= width && tables[id].size % width === 0 && tables[id].size <= width * 65536);
  const headers = await read(tables.phdr);
  const presets = [];
  for (let pos = 0; pos + 38 < headers.length; pos += 38)
    presets.push({ name: text(headers.subarray(pos, pos + 20)), bank: u16(headers, pos + 22), program: u16(headers, pos + 20) });
  return { presets, tables, lists };
}

function chunk(tag, parts) {
  const body = new Blob(parts);
  const length = new Uint8Array(4);
  put32(length, 0, body.size);
  return new Blob([tag, length, body, new Uint8Array(body.size % 2)]);
}

// Copy only the zones, modulators, instruments and PCM samples reachable from
// this program. File slices keep the full input outside the WASM heap.
export async function extractPresetFile(directory, presetId, checkSize) {
  const { presets, lists, tables } = directory;
  const index = presets.findIndex(p => p.bank + ":" + p.program === presetId);
  check(index >= 0);
  const data = Object.fromEntries(await Promise.all(Object.entries(tables)
    .filter(([id]) => id in widths).map(async ([id, blob]) => [id, await read(blob)])));
  const out = Object.fromEntries(Object.keys(widths).map(id => [id, []]));
  function row(id, i) {
    const start = i * widths[id];
    check(i >= 0 && start + widths[id] <= data[id].length);
    return data[id].slice(start, start + widths[id]);
  }
  const samples = await chunks(lists.sdta);
  check(samples.smpl);
  const pcm = [], lowBytes = [], sampleIds = new Map(), instrumentIds = new Map();
  let points = 0;
  function sample(old) {
    if (sampleIds.has(old)) return sampleIds.get(old);
    check(old + 1 < data.shdr.length / 46);
    const h = row("shdr", old);
    const start = u32(h, 20), end = u32(h, 24), type = u16(h, 44);
    if (![1, 2, 4, 8].includes(type)) throw new Error("Single-preset loading requires a PCM SF2 SoundFont.");
    check(end > start && end * 2 <= samples.smpl.size);
    const id = out.shdr.length;
    sampleIds.set(old, id);
    out.shdr.push(h);
    const length = end - start;
    checkSize((points + length + 46) * (samples.sm24 ? 3 : 2));
    pcm.push(samples.smpl.slice(start * 2, end * 2), new Uint8Array(92));
    if (samples.sm24) lowBytes.push(samples.sm24.slice(start, end), new Uint8Array(46));
    for (const pos of [20, 24, 28, 32]) put32(h, pos, points + Math.max(0, Math.min(length, u32(h, pos) - start)));
    points += length + 46;
    if (type !== 1) put16(h, 42, sample(u16(h, 42)));
    return id;
  }
  function zones(headId, old, prefix, linkOp, remap) {
    const bag = prefix + "bag", gen = prefix + "gen", mod = prefix + "mod";
    const field = headId === "phdr" ? 24 : 20;
    const h = row(headId, old);
    const first = u16(h, field), end = u16(row(headId, old + 1), field);
    check(first <= end);
    put16(h, field, out[bag].length);
    out[headId].push(h);
    for (let i = first; i < end; i++) {
      const current = row(bag, i), next = row(bag, i + 1);
      const offsets = new Uint8Array(4);
      put16(offsets, 0, out[gen].length);
      put16(offsets, 2, out[mod].length);
      out[bag].push(offsets);
      for (let j = u16(current, 2); j < u16(next, 2); j++) out[mod].push(row(mod, j));
      for (let j = u16(current, 0); j < u16(next, 0); j++) {
        const g = row(gen, j);
        if (u16(g, 0) === linkOp) put16(g, 2, remap(u16(g, 2)));
        out[gen].push(g);
      }
    }
  }
  zones("phdr", index, "p", 41, old => {
    if (!instrumentIds.has(old)) {
      instrumentIds.set(old, out.inst.length);
      zones("inst", old, "i", 53, sample);
    }
    return instrumentIds.get(old);
  });
  for (const [head, prefix, field] of [["phdr", "p", 24], ["inst", "i", 20]]) {
    const terminal = row(head, data[head].length / widths[head] - 1);
    put16(terminal, field, out[prefix + "bag"].length);
    out[head].push(terminal);
    const bag = new Uint8Array(4);
    put16(bag, 0, out[prefix + "gen"].length);
    put16(bag, 2, out[prefix + "mod"].length);
    out[prefix + "bag"].push(bag);
    out[prefix + "gen"].push(new Uint8Array(4));
    out[prefix + "mod"].push(new Uint8Array(10));
  }
  out.shdr.push(row("shdr", data.shdr.length / widths.shdr - 1));
  const result = chunk("RIFF", ["sfbk", chunk("LIST", ["INFO", lists.INFO]),
    chunk("LIST", ["sdta", chunk("smpl", pcm), ...(samples.sm24 ? [chunk("sm24", lowBytes)] : [])]),
    chunk("LIST", ["pdta", ...Object.entries(out).map(([id, parts]) => chunk(id, parts))])]);
  checkSize(result.size);
  return result;
}
