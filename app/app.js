"use strict";
const el = (id) => document.getElementById(id);
const plot = el("plot"),
  ctx = plot.getContext("2d");
const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
let current = null,
  selection = 0,
  overlay = true,
  area = null;
let operation = 0,
  worker = null,
  pendingSettings = 0;
let previousEdit = null;
let bitmap = document.createElement("canvas");
const demoBytes = Uint8Array.from(atob(EXAMPLE.pixels), (c) => c.charCodeAt(0));
const demoView = new DataView(demoBytes.buffer);
const example = {
  width: EXAMPLE.width,
  height: EXAMPLE.height,
  data: Float64Array.from({ length: demoBytes.length / 2 }, (_, i) =>
    demoView.getUint16(i * 2, true),
  ),
};

function settings() {
  return {
    count: el("count").valueAsNumber,
    bounds: el("bounds").value,
    thickness: el("thickness").valueAsNumber,
    bright: el("polarity").value === "bright",
    threshold: Number(el("threshold").value),
  };
}

function notice(message = "") {
  el("notice").textContent = message;
  el("notice").hidden = !message;
}

function setSelected(id) {
  selection = id;
  const row = current.result.rows[id - 1];
  el("selected").textContent = row ? row.band_id : "Band selection";
  const demoGap =
    row &&
    current.isDemo &&
    current.result.labels[70 * example.width + 20] === id &&
    current.result.labels[70 * example.width + 55] === id &&
    current.result.labels[70 * example.width + 40] === 0;
  el("selection-note").textContent = demoGap
    ? "Both fragments share one band ID across the bubble."
    : row
      ? `Lane ${row.lane} · ${format.format(row.area_px)} visible pixels · rows ${row.y0}–${row.y1 - 1}`
      : "Select a band in the image or table.";
  for (const tr of el("rows").rows) {
    const active = Number(tr.dataset.id) === id;
    tr.classList.toggle("active", active);
    tr.querySelector("button")?.setAttribute("aria-pressed", String(active));
  }
  el("correct").disabled = !row || el("run").disabled;
  el("merge").disabled =
    el("correct").disabled ||
    !current.result.rows.some((other) => other !== row && other.lane === row.lane);
  el("undo").disabled = !previousEdit || el("run").disabled;
  paintBitmap();
  draw();
}

function paintBitmap() {
  if (!current) return;
  const { image, gray, result } = current;
  bitmap.width = image.width;
  bitmap.height = image.height;
  const c = bitmap.getContext("2d"),
    frame = c.createImageData(image.width, image.height);
  for (let i = 0; i < gray.length; i++) {
    const id = result.labels[i],
      g = gray[i],
      offset = 4 * i;
    if (overlay && id) {
      const color = id === selection ? [255, 185, 80] : [70, 210, 189];
      for (let j = 0; j < 3; j++) frame.data[offset + j] = 0.22 * g + 0.78 * color[j];
    } else frame.data[offset] = frame.data[offset + 1] = frame.data[offset + 2] = g;
    frame.data[offset + 3] = 255;
  }
  c.putImageData(frame, 0, 0);
}

function draw() {
  if (!current) return;
  const { image, result } = current;
  const cw = plot.clientWidth,
    ch = plot.clientHeight,
    dpr = window.devicePixelRatio || 1;
  if (!cw || !ch) return;
  plot.width = Math.round(cw * dpr);
  plot.height = Math.round(ch * dpr);
  ctx.scale(dpr, dpr);
  const scale = Math.min((cw - 40) / image.width, (ch - 42) / image.height);
  const w = scale * image.width,
    h = scale * image.height;
  const x = 26 + (cw - 34 - w) / 2,
    y = 23 + (ch - 40 - h) / 2;
  area = { x, y, w, h, scale };
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, x, y, w, h);
  ctx.font = "12px ui-monospace,monospace";
  ctx.textAlign = "right";
  ctx.fillStyle = "#c6ccdb";
  for (let k = 0; k < 3; k++) {
    const coord = Math.round(((image.height - 1) * k) / 2);
    ctx.fillText(coord, x - 5, y + coord * scale + 4);
  }
  ctx.textAlign = "center";
  ctx.strokeStyle = "rgba(248,250,255,.75)";
  ctx.lineWidth = 1;
  for (const [i, [left, right]] of result.lanes.entries()) {
    const center = x + (scale * (left + right)) / 2;
    if ((right - left) * scale > 40) ctx.fillText("L" + (i + 1), center, y - 7);
    if (overlay) {
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      for (const edge of [left, right]) {
        ctx.moveTo(x + edge * scale, y);
        ctx.lineTo(x + edge * scale, y + h);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  const row = result.rows[selection - 1];
  if (row && overlay) {
    const horizontal = x + row.x0 * scale,
      vertical = y + row.y0 * scale;
    ctx.strokeStyle = "#6d430b";
    ctx.lineWidth = 2;
    ctx.strokeRect(
      horizontal - 3,
      vertical - 3,
      (row.x1 - row.x0) * scale + 6,
      (row.y1 - row.y0) * scale + 6,
    );
    ctx.strokeStyle = "#ffcc7b";
    ctx.lineWidth = 1;
    ctx.strokeRect(
      horizontal - 3,
      vertical - 3,
      (row.x1 - row.x0) * scale + 6,
      (row.y1 - row.y0) * scale + 6,
    );
  }
}

function grayscaleForDisplay(image) {
  const stride = Math.max(1, Math.ceil(image.data.length / 60000));
  const values = [];
  for (let i = 0; i < image.data.length; i += stride) values.push(image.data[i]);
  values.sort((a, b) => a - b);
  const low = values[Math.floor(values.length * 0.005)],
    high = values[Math.floor(values.length * 0.995)];
  return Uint8ClampedArray.from(image.data, (v) => (255 * (v - low)) / (high - low || 1));
}

function table() {
  const body = el("rows");
  body.replaceChildren();
  const { rows, lanes } = current.result;
  el("bandcount").textContent =
    `${rows.length} bands · ${lanes.length} ${lanes.length === 1 ? "lane" : "lanes"}`;
  for (const [i, row] of rows.entries()) {
    const tr = body.insertRow();
    tr.dataset.id = i + 1;
    const button = document.createElement("button");
    button.textContent = row.band_id;
    button.setAttribute("aria-label", "Select " + row.band_id);
    tr.insertCell().append(button);
    tr.addEventListener("click", () => setSelected(i + 1));
    for (const n of [row.lane, row.area_px, row.mean_signal, row.integrated_signal])
      tr.insertCell().textContent = format.format(n);
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = "No bands detected. Check the polarity, lane bounds, and score threshold.";
  }
  el("export").disabled = false;
}

function invalidate() {
  operation++;
  worker?.terminate();
  worker = null;
  return operation;
}

async function analyze(image, name, isDemo, serial = invalidate(), splitDemo = false) {
  const requested = settings(),
    revision = pendingSettings;
  notice();
  el("status").textContent = "Analyzing…";
  el("run").disabled = true;
  const success = (result) => {
    if (serial !== operation) return;
    worker?.terminate();
    worker = null;
    el("run").disabled = false;
    if (result.error) {
      notice(result.error);
      el("status").textContent = "Check the settings and try again.";
      return;
    }
    if (splitDemo) result = BandEdits.splitExample(result, image.width).result;
    previousEdit = null;
    const prev = current;
    current = {
      image,
      name,
      isDemo,
      result,
      gray: prev?.image === image ? prev.gray : grayscaleForDisplay(image),
    };
    el("source").textContent = name;
    el("dimensions").textContent = `${image.width} × ${image.height} px`;
    table();
    const id = isDemo ? result.labels[70 * image.width + 20] : 0;
    setSelected(id || (result.rows.length ? 1 : 0));
    el("status").textContent =
      revision === pendingSettings ? "Analysis complete" : "Settings changed · run to apply";
  };
  try {
    if (location.protocol === "file:" || typeof Worker === "undefined") {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (serial === operation) success(BlotModel.analyze(image, requested, EXAMPLE.weights));
    } else {
      worker = new Worker("worker.js");
      worker.onmessage = (e) => success(e.data);
      worker.onerror = (e) => success({ error: e.message || "Analysis worker could not start." });
      worker.postMessage({ image, settings: requested, weights: EXAMPLE.weights });
    }
  } catch (e) {
    success({ error: e.message });
  }
}

function defaults(count) {
  el("count").value = count;
  el("thickness").value = 8;
  el("bounds").value = "";
  el("polarity").value = "dark";
  el("threshold").value = "0.65";
  el("score").value = "0.65";
}
function displayMode(value) {
  overlay = value;
  el("raw").setAttribute("aria-pressed", String(!value));
  el("overlay").setAttribute("aria-pressed", String(value));
  for (const legend of document.querySelectorAll(".legend"))
    legend.style.visibility = value ? "visible" : "hidden";
  paintBitmap();
  draw();
}

el("file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const serial = invalidate();
  notice();
  el("run").disabled = true;
  el("status").textContent = "Reading image…";
  try {
    const image = await BlotImages.read(file);
    if (serial !== operation) return;
    defaults(1);
    el("thickness").value = Math.min(8, image.height - 1);
    await analyze(image, file.name, false, serial);
  } catch (e) {
    if (serial === operation) {
      notice(e.message);
      el("status").textContent = "Image could not be opened.";
      el("run").disabled = false;
    }
  } finally {
    event.target.value = "";
  }
});
el("import").onclick = () => el("file").click();
el("settings").onsubmit = (e) => {
  e.preventDefault();
  if (current) analyze(current.image, current.name, current.isDemo);
};
el("settings").oninput = () => {
  pendingSettings++;
  el("score").value = Number(el("threshold").value).toFixed(2);
  el("status").textContent = "Settings changed · run to apply";
};
el("split-demo").onclick = () => {
  defaults(3);
  displayMode(true);
  analyze(example, "Split-band exercise", true, invalidate(), true);
};
el("reset").onclick = () => {
  defaults(3);
  displayMode(true);
  analyze(example, "Bubble example", true);
};
el("raw").onclick = () => displayMode(false);
el("overlay").onclick = () => displayMode(true);
plot.onclick = (e) => {
  if (!current || !area) return;
  const r = plot.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left - area.x) / area.scale),
    y = Math.floor((e.clientY - r.top - area.y) / area.scale);
  if (x < 0 || x >= current.image.width || y < 0 || y >= current.image.height) return;
  const id = current.result.labels[y * current.image.width + x];
  if (id) setSelected(id);
};
el("export").onclick = () => {
  if (!current) return;
  const cols = [
    "band_id",
    "lane",
    "band",
    "x0",
    "y0",
    "x1",
    "y1",
    "area_px",
    "mean_signal",
    "integrated_signal",
  ];
  const csv =
    [cols, ...current.result.rows.map((row) => cols.map((key) => row[key]))]
      .map((r) => r.join(","))
      .join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.download = current.name.replace(/\.[^.]+$/, "") + "-bands.csv";
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
new ResizeObserver(draw).observe(plot);
analyze(example, "Bubble example", true);
