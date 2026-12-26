// Run with node tests/bands.cjs. Golden measurements come from blotflow.ipynb on the bundled uint16 image.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
function asset(file) {
  return fs.readFileSync(path.join(__dirname, "..", "app", file), "utf8");
}
const example = vm.runInThisContext(asset("example.js") + "\nEXAMPLE");
const model = vm.runInThisContext(asset("analysis.js") + "\nBlotModel");
const pixels = Buffer.from(example.pixels, "base64");
const data = Float64Array.from({ length: pixels.length / 2 }, (_, i) => pixels.readUInt16LE(i * 2));
const image = { width: example.width, height: example.height, data };
const settings = { count: 3, bounds: "", thickness: 8, threshold: 0.65, bright: false };
const result = model.analyze(image, settings, example.weights);
assert.deepEqual(
  result.rows.map((row) => [row.area_px, row.integrated_signal]),
  [
    [328, 64879],
    [317, 71209],
    [457, 78794],
    [322, 53011],
    [323, 60375],
    [266, 44518],
    [420, 30809],
  ],
);
const labelAt = (x, y) => result.labels[y * image.width + x];
assert.equal(labelAt(20, 70), 2);
assert.equal(labelAt(40, 70), 0);
assert.equal(labelAt(55, 70), 2);
assert.notEqual(labelAt(114, 77), labelAt(114, 90));
const bright = model.analyze(
  { ...image, data: data.map((v) => 4000 - v) },
  { ...settings, bright: true },
  example.weights,
);
assert.deepEqual(bright.labels, result.labels);
const blank = model.analyze(
  { ...image, data: new Float64Array(data.length) },
  settings,
  example.weights,
);
assert.equal(blank.rows.length, 0);
assert.throws(
  () => model.analyze(image, { ...settings, bounds: "10:70,60:130" }, example.weights),
  /ordered/,
);
console.log(
  "Passed notebook parity, bubble grouping, neighboring bands, polarity, blank exposure, and lane bounds.",
);

const edits = vm.runInThisContext(asset("corrections.js") + "\nBandEdits");
const split = edits.splitExample(result, image.width).result;
assert.equal(split.rows.length, 8);
assert.notEqual(split.labels[70 * image.width + 20], split.labels[70 * image.width + 55]);
const restored = edits.merge(split, 2, 8);
assert.deepEqual(restored.result.labels, result.labels);
assert.deepEqual(restored.result.rows, result.rows);
assert.equal(split.rows.length, 8);
const reverse = edits.merge(split, 8, 2);
assert.equal(reverse.result.rows[reverse.id - 1].band_id, "L1-B3");
assert.equal(reverse.result.rows[reverse.id - 1].integrated_signal, 71209);
assert.throws(() => edits.merge(result, 2, 3), /one lane/);

const crop = edits.cropFor(image, result, 2);
const draft = edits.maskFor(result, image.width, crop, new Set([2]));
const erasedPixel = 70 * image.width + 20;
draft[(70 - crop.top) * crop.width + 20 - crop.left] = 0;
const accepted = edits.replace(result, image.width, 2, crop, draft);
assert.equal(accepted.result.labels[erasedPixel], 0);
assert.equal(result.labels[erasedPixel], 2);
assert.equal(accepted.result.rows[1].area_px, 316);
assert.equal(accepted.result.rows[1].integrated_signal, 71209 - result.signal[erasedPixel]);
assert.throws(
  () => edits.replace(result, image.width, 2, crop, new Uint8Array(draft.length)),
  /visible pixel/,
);
console.log(
  "Passed immutable draft edits, native-intensity remeasurement, same-lane merge in either order, and exact bubble-gap preservation.",
);
