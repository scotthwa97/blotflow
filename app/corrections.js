"use strict";
const BandEdits = (() => {
  function cropFor(image, result, id) {
    const row = result.rows[id - 1],
      [left, right] = result.lanes[row.lane - 1];
    const pad = Math.max(8, Math.ceil((row.y1 - row.y0) * 1.25));
    const top = Math.max(0, row.y0 - pad),
      bottom = Math.min(image.height, row.y1 + pad);
    return { left, top, width: right - left, height: bottom - top };
  }
  function maskFor(result, imageWidth, crop, ids) {
    const mask = new Uint8Array(crop.width * crop.height);
    for (let y = 0; y < crop.height; y++) {
      const offset = (crop.top + y) * imageWidth + crop.left;
      for (let x = 0; x < crop.width; x++)
        mask[y * crop.width + x] = ids.has(result.labels[offset + x]);
    }
    return mask;
  }
  function measure(signal, imageWidth, crop, mask) {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = 0,
      y1 = 0,
      area = 0,
      total = 0;
    for (let y = 0; y < crop.height; y++)
      for (let x = 0; x < crop.width; x++) {
        if (!mask[y * crop.width + x]) continue;
        const xx = x + crop.left,
          yy = y + crop.top;
        area++;
        total += Math.max(0, signal[yy * imageWidth + xx]);
        x0 = Math.min(x0, xx);
        y0 = Math.min(y0, yy);
        x1 = Math.max(x1, xx + 1);
        y1 = Math.max(y1, yy + 1);
      }
    return {
      x0,
      y0,
      x1,
      y1,
      area_px: area,
      integrated_signal: total,
      mean_signal: area ? total / area : 0,
    };
  }
  function replace(result, width, id, crop, mask) {
    const measured = measure(result.signal, width, crop, mask);
    if (!measured.area_px) throw Error("The corrected band needs at least one visible pixel.");
    const labels = result.labels.slice(),
      rows = result.rows.slice();
    for (let y = 0; y < crop.height; y++)
      for (let x = 0; x < crop.width; x++) {
        const i = (y + crop.top) * width + crop.left + x;
        if (mask[y * crop.width + x]) {
          if (labels[i] && labels[i] !== id)
            throw Error("The proposed mask overlaps another band.");
          labels[i] = id;
        } else if (labels[i] === id) labels[i] = 0;
      }
    rows[id - 1] = { ...rows[id - 1], ...measured };
    return { result: { ...result, labels, rows }, id };
  }
  function merge(result, keep, remove) {
    const a = result.rows[keep - 1],
      b = result.rows[remove - 1];
    if (!a || !b || keep === remove || a.lane !== b.lane)
      throw Error("Choose two different bands from one lane.");
    const area = a.area_px + b.area_px,
      total = a.integrated_signal + b.integrated_signal;
    const row = {
      ...a,
      x0: Math.min(a.x0, b.x0),
      y0: Math.min(a.y0, b.y0),
      x1: Math.max(a.x1, b.x1),
      y1: Math.max(a.y1, b.y1),
      area_px: area,
      integrated_signal: total,
      mean_signal: total / area,
    };
    const rows = result.rows.slice();
    rows[keep - 1] = row;
    rows.splice(remove - 1, 1);
    const labels = result.labels.map((old) => {
      const id = old === remove ? keep : old;
      return id > remove ? id - 1 : id;
    });
    return { result: { ...result, labels, rows }, id: keep > remove ? keep - 1 : keep };
  }
  // Reproduce a split annotation on the existing example for the merge exercise.
  function splitExample(result, width) {
    const id = result.labels[70 * width + 20],
      row = result.rows[id - 1];
    const crop = { left: row.x0, top: row.y0, width: row.x1 - row.x0, height: row.y1 - row.y0 };
    const left = maskFor(result, width, crop, new Set([id])),
      right = new Uint8Array(left.length);
    for (let i = 0; i < left.length; i++) {
      if (crop.left + (i % crop.width) >= 40) {
        right[i] = left[i];
        left[i] = 0;
      }
    }
    const first = replace(result, width, id, crop, left);
    const newId = first.result.rows.length + 1;
    const part = replace(first.result, width, newId, crop, right);
    part.result.rows[newId - 1] = {
      ...part.result.rows[newId - 1],
      lane: row.lane,
      band: 3,
      band_id: "L1-B3",
    };
    return { result: part.result, id };
  }
  return { cropFor, maskFor, measure, replace, merge, splitExample };
})();
