// Browser implementation of the feature extraction and grouping in blotflow.ipynb.
"use strict";
const BlotModel = (() => {
  function median(sorted) {
    const middle = Math.floor(sorted.length / 2);
    return (sorted[middle] + sorted[(sorted.length - 1) >> 1]) / 2;
  }

  function laneRanges(width, count, bounds) {
    const lanes = [];
    if (bounds.trim()) {
      for (const part of bounds.split(",")) {
        const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(part);
        if (!match) throw Error("Enter lane bounds in the form 12:65, 80:135.");
        lanes.push([Number(match[1]), Number(match[2])]);
      }
    } else {
      if (!Number.isInteger(count) || count < 1 || count * 3 > width)
        throw Error("Each lane needs at least three columns. Reduce the lane count.");
      for (let i = 0; i < count; i++)
        lanes.push([Math.floor((width * i) / count), Math.floor((width * (i + 1)) / count)]);
    }
    let previous = 0;
    for (const [left, right] of lanes) {
      if (left < previous || right > width || right - left < 3)
        throw Error(
          "Lane bounds must be ordered, inside the image, and at least three columns wide.",
        );
      previous = right;
    }
    return lanes;
  }

  function reflect(index, length) {
    const period = 2 * (length - 1);
    const pos = ((index % period) + period) % period;
    return pos < length ? pos : period - pos;
  }

  function contrastMap(data, stride, left, width, height, thickness, bright) {
    const radius = 3 * thickness;
    const contrast = new Float64Array(width * height);
    const window = new Float64Array(2 * radius + 1);
    // Slide the sorted vertical window one row at a time.
    for (let x = 0; x < width; x++) {
      const value = (y) => data[reflect(y, height) * stride + left + x];
      for (let k = -radius; k <= radius; k++) window[k + radius] = value(k);
      window.sort();
      for (let y = 0; y < height; y++) {
        contrast[y * width + x] = (window[radius] - value(y)) * (bright ? -1 : 1);
        const old = value(y - radius),
          next = value(y + radius + 1);
        if (old === next) continue;
        let i = window.indexOf(old);
        while (i > 0 && next < window[i - 1]) {
          window[i] = window[i - 1];
          i--;
        }
        while (i + 1 < window.length && next > window[i + 1]) {
          window[i] = window[i + 1];
          i++;
        }
        window[i] = next;
      }
    }
    return contrast;
  }

  function boxMean(values, width, height, radius, vertical) {
    const output = new Float64Array(values.length);
    const length = vertical ? height : width;
    const nLines = vertical ? width : height;
    const step = vertical ? width : 1;
    for (let line = 0; line < nLines; line++) {
      const origin = vertical ? line : line * width;
      const at = (k) => values[origin + step * Math.max(0, Math.min(length - 1, k))];
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += at(k);
      for (let k = 0; k < length; k++) {
        output[origin + step * k] = sum / (2 * radius + 1);
        sum += at(k + radius + 1) - at(k - radius);
      }
    }
    return output;
  }

  function analyze(image, settings, weights) {
    const { data, width, height } = image;
    const { count, bounds, thickness, threshold, bright } = settings;
    if (!Number.isInteger(thickness) || thickness < 1 || thickness >= height || thickness > 100)
      throw Error("Choose a band thickness of 1–100 px, smaller than the image height.");
    if (!(threshold > 0 && threshold < 1)) throw Error("Threshold must be between zero and one.");
    const lanes = laneRanges(width, count, bounds);
    const labels = new Uint32Array(data.length),
      rows = [];
    const signal = new Float64Array(data.length);
    const cutoff = Math.log(threshold / (1 - threshold));
    for (const [laneIndex, [left, right]] of lanes.entries()) {
      const w = right - left,
        diffs = new Float64Array((w - 1) * height);
      let low = Infinity,
        high = -Infinity,
        di = 0;
      for (let y = 0; y < height; y++) {
        for (let x = left; x < right; x++) {
          const value = data[y * width + x];
          low = Math.min(low, value);
          high = Math.max(high, value);
          if (x > left) diffs[di++] = value - data[y * width + x - 1];
        }
      }
      if (high === low) continue;
      const center = median(diffs.sort());
      for (let i = 0; i < di; i++) diffs[i] = Math.abs(diffs[i] - center);
      const noise = Math.max(median(diffs.sort()) / 0.9539, (high - low) * 1e-6, Number.EPSILON);
      const contrast = contrastMap(data, width, left, w, height, thickness, bright);
      for (let y = 0; y < height; y++) {
        signal.set(contrast.subarray(y * w, (y + 1) * w), y * width + left);
      }
      const local = contrast.map((v) => Math.max(-6, Math.min(20, v / noise)) / 5);
      const along = boxMean(local, w, height, Math.max(1, thickness >> 1), false);
      const patch = boxMean(along, w, height, Math.max(1, thickness >> 2), true);
      const mask = new Uint8Array(local.length),
        support = new Uint32Array(height);
      for (let i = 0; i < mask.length; i++) {
        const score =
          weights[0] + weights[1] * local[i] + weights[2] * along[i] + weights[3] * patch[i];
        if (score >= cutoff && contrast[i] > 0) {
          mask[i] = 1;
          support[Math.floor(i / w)]++;
        }
      }
      const minWidth = Math.max(2, Math.ceil(w * 0.06));
      let band = 0,
        y = 0;
      while (y < height) {
        if (support[y] < minWidth) {
          y++;
          continue;
        }
        const top = y;
        let area = 0;
        while (y < height && support[y] >= minWidth) area += support[y++];
        if (area < Math.max(4, minWidth * Math.max(2, Math.floor(thickness / 3)))) continue;
        let x0 = right,
          x1 = left,
          total = 0;
        for (let yy = top; yy < y; yy++) {
          for (let x = 0; x < w; x++) {
            if (!mask[yy * w + x]) continue;
            labels[yy * width + left + x] = rows.length + 1;
            x0 = Math.min(left + x, x0);
            x1 = Math.max(x1, left + x + 1);
            total += contrast[yy * w + x];
          }
        }
        band++;
        rows.push({
          band_id: `L${laneIndex + 1}-B${band}`,
          lane: laneIndex + 1,
          band,
          x0,
          y0: top,
          x1,
          y1: y,
          area_px: area,
          mean_signal: total / area,
          integrated_signal: total,
        });
      }
    }
    return { labels, rows, lanes, signal };
  }
  return { analyze };
})();
