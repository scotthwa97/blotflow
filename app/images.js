// Keep native grayscale values for scientific image formats.
"use strict";
const BlotImages = (() => {
  function checkSize(w, h) {
    if (w < 3 || h < 3 || w * h > 4_194_304)
      throw Error(
        "Use an image at least 3 × 3 px and up to 4 megapixels. Crop large exposures to the blot.",
      );
  }
  async function inflate(bytes, size) {
    const reader = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"))
      .getReader();
    const raw = new Uint8Array(size);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) {
        await reader.cancel();
        throw Error("Image data exceeds the declared dimensions.");
      }
      raw.set(value, offset);
      offset += value.length;
    }
    if (offset !== size) throw Error("Image data is incomplete.");
    return raw;
  }

  async function grayscalePNG(bytes, v, w, h, bits) {
    if (![8, 16].includes(bits) || bytes[28] !== 0)
      throw Error("Use a non-interlaced 8- or 16-bit grayscale PNG.");
    const parts = [];
    for (let i = 8; i + 12 <= bytes.length; ) {
      const size = v.getUint32(i);
      const name = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
      if (i + size + 12 > bytes.length) throw Error("Invalid PNG chunk.");
      if (name === "acTL" || name === "tRNS") throw Error("Use one opaque exposure.");
      if (name === "IDAT") parts.push(bytes.subarray(i + 8, i + 8 + size));
      i += size + 12;
    }
    const bpp = bits / 8,
      stride = w * bpp + 1;
    const raw = await inflate(await new Blob(parts).arrayBuffer(), stride * h);
    const data = new Float64Array(w * h);
    for (let y = 0; y < h; y++) {
      const start = y * stride + 1,
        filter = raw[start - 1];
      if (filter > 4) throw Error("Unsupported PNG filter.");
      for (let k = 0; k < stride - 1; k++) {
        const i = start + k;
        const a = k >= bpp ? raw[i - bpp] : 0;
        const b = y ? raw[i - stride] : 0;
        const c = k >= bpp && y ? raw[i - bpp - stride] : 0;
        const p = a + b - c;
        const da = Math.abs(p - a),
          db = Math.abs(p - b),
          dc = Math.abs(p - c);
        const paeth = da <= db && da <= dc ? a : db <= dc ? b : c;
        const delta = [0, a, b, Math.floor((a + b) / 2), paeth][filter];
        raw[i] += delta;
      }
      for (let x = 0; x < w; x++) {
        const i = start + bpp * x;
        data[y * w + x] = bpp === 1 ? raw[i] : raw[i] * 256 + raw[i + 1];
      }
    }
    return { width: w, height: h, data };
  }

  async function grayscaleTIFF(bytes, v) {
    const le = bytes[0] === 73;
    const u16 = (i) => v.getUint16(i, le),
      u32 = (i) => v.getUint32(i, le);
    if (u16(2) !== 42) throw Error("Save BigTIFF as a standard grayscale TIFF or PNG.");
    const start = u32(4),
      entries = u16(start),
      tags = new Map();
    if (u32(start + 2 + entries * 12) !== 0)
      throw Error("Select one exposure from the TIFF stack.");
    for (let n = 0; n < entries; n++) {
      const i = start + 2 + n * 12,
        type = u16(i + 2),
        count = u32(i + 4);
      const size = { 1: 1, 3: 2, 4: 4 }[type];
      if (!size) continue;
      const offset = count * size > 4 ? u32(i + 8) : i + 8;
      if (offset + count * size > bytes.length) throw Error("Invalid TIFF tag.");
      tags.set(u16(i), { type, count, offset, size });
    }
    const entry = (tag, fallback, j = 0) => {
      const t = tags.get(tag);
      if (!t) return fallback;
      if (j >= t.count) throw Error("TIFF is missing a strip.");
      const offset = t.offset + j * t.size;
      return t.type === 1 ? bytes[offset] : t.type === 3 ? u16(offset) : u32(offset);
    };
    const w = entry(256, 0),
      h = entry(257, 0);
    checkSize(w, h);
    const bits = entry(258, 1),
      photo = entry(262, 1),
      method = entry(259, 1);
    const predictor = entry(317, 1),
      stripHeight = entry(278, h);
    if (
      ![8, 16].includes(bits) ||
      entry(277, 1) !== 1 ||
      ![0, 1].includes(photo) ||
      entry(339, 1) !== 1 ||
      ![1, 8, 32946].includes(method) ||
      ![1, 2].includes(predictor) ||
      entry(274, 1) !== 1 ||
      !tags.has(273) ||
      !tags.has(279) ||
      stripHeight < 1
    )
      throw Error(
        "Use a single upright grayscale TIFF (8/16-bit, strips, uncompressed or Deflate), or export a grayscale PNG.",
      );
    const data = new Float64Array(w * h),
      maximum = 2 ** bits - 1;
    for (let y = 0, strip = 0; y < h; y += stripHeight, strip++) {
      const pixels = w * Math.min(h - y, stripHeight),
        nbytes = pixels * (bits / 8);
      const offset = entry(273, 0, strip),
        length = entry(279, 0, strip);
      if (offset + length > bytes.length) throw Error("TIFF strip exceeds the file size.");
      let raw = bytes.subarray(offset, offset + length);
      if (method !== 1) raw = await inflate(raw, nbytes);
      if (raw.length < nbytes) throw Error("Incomplete TIFF strip.");
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      let last = 0;
      for (let i = 0; i < pixels; i++) {
        const sample = bits === 8 ? raw[i] : view.getUint16(i * 2, le);
        last = predictor === 2 && i % w ? (last + sample) & maximum : sample;
        data[y * w + i] = photo === 0 ? maximum - last : last;
      }
    }
    return { width: w, height: h, data };
  }

  async function read(file) {
    if (file.size > 64 * 1024 * 1024) throw Error("Choose an exposure smaller than 64 MB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const v = new DataView(bytes.buffer);
    if (bytes.length < 8) throw Error("This file is too short to contain an image.");
    if (v.getUint16(0) === 0x4949 || v.getUint16(0) === 0x4d4d) return grayscaleTIFF(bytes, v);
    const png = v.getUint32(0) === 0x89504e47;
    if (png) {
      const w = v.getUint32(16),
        h = v.getUint32(20);
      checkSize(w, h);
      if (bytes[25] === 0) return grayscalePNG(bytes, v, w, h, bytes[24]);
      if (bytes[24] === 16)
        throw Error("Export 16-bit color images as 16-bit grayscale PNG to preserve intensity.");
      for (let i = 8; i + 12 <= bytes.length; i += 12 + v.getUint32(i))
        if (v.getUint32(i + 4) === 0x6163544c) throw Error("Use a single-frame PNG.");
    } else if (v.getUint16(0) !== 0xffd8) throw Error("Choose a PNG, JPEG, or grayscale TIFF.");
    const bitmap = await createImageBitmap(file);
    try {
      const w = bitmap.width,
        h = bitmap.height;
      checkSize(w, h);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const data = new Float64Array(w * h);
      for (let i = 0; i < data.length; i++) {
        if (pixels[4 * i + 3] !== 255) throw Error("Flatten transparent pixels before importing.");
        data[i] = 0.2126 * pixels[4 * i] + 0.7152 * pixels[4 * i + 1] + 0.0722 * pixels[4 * i + 2];
      }
      return { width: w, height: h, data };
    } finally {
      bitmap.close();
    }
  }
  return { read };
})();
