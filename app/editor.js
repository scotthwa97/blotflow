// Draft masks live inside the dialog. Only Apply updates the measurement table and CSV.
"use strict";
(() => {
  const dialog = el("editor"),
    canvas = el("edit-plot"),
    context = canvas.getContext("2d");
  let draft = null,
    placement = null,
    stroke = null,
    nextCrop = 0;
  function makeCrop(row, other) {
    const bounds = other
      ? { ...row, y0: Math.min(row.y0, other.y0), y1: Math.max(row.y1, other.y1) }
      : row;
    return BandEdits.cropFor(current.image, { lanes: current.result.lanes, rows: [bounds] }, 1);
  }
  function resetCrop() {
    const { id, mode, row } = draft;
    const other = mode === "merge" ? Number(el("other-band").value) : 0;
    const crop = makeCrop(row, current.result.rows[other - 1]);
    const size = crop.width * crop.height;
    const gray = new Uint8Array(size),
      blocked = new Uint8Array(size);
    for (let y = 0; y < crop.height; y++)
      for (let x = 0; x < crop.width; x++) {
        const i = y * crop.width + x,
          original = (crop.top + y) * current.image.width + crop.left + x;
        gray[i] = current.gray[original];
        const label = current.result.labels[original];
        blocked[i] = Boolean(label && label !== id && label !== other);
      }
    const mask = BandEdits.maskFor(
      current.result,
      current.image.width,
      crop,
      new Set([id, other].filter(Boolean)),
    );
    // Explicit brush strokes take precedence over subsequent model predictions.
    Object.assign(draft, {
      crop: { ...crop, gray, key: ++nextCrop },
      mask,
      blocked,
      other,
      points: [],
      strokes: new Int8Array(size),
      pending: false,
      needsPreview: false,
      edited: mode === "merge",
    });
    stroke = null;
    el("show-mask").checked = true;
    el("edit-status").textContent =
      mode === "merge"
        ? "Review the union before applying."
        : "Place points on the band and bubble, then preview. Paint or erase for exact pixel edits.";
    update();
  }
  function drawDraft() {
    if (!draft || !dialog.open) return;
    const { crop, mask, points } = draft;
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    context.scale(dpr, dpr);
    const scale = Math.min((w - 12) / crop.width, (h - 12) / crop.height);
    const left = (w - scale * crop.width) / 2,
      top = (h - scale * crop.height) / 2;
    placement = { scale, left, top };
    const bitmap = document.createElement("canvas");
    bitmap.width = crop.width;
    bitmap.height = crop.height;
    const c = bitmap.getContext("2d"),
      frame = c.createImageData(crop.width, crop.height);
    for (let i = 0; i < mask.length; i++) {
      const val = crop.gray[i],
        start = 4 * i;
      frame.data[start] = frame.data[start + 1] = frame.data[start + 2] = val;
      if (el("show-mask").checked && mask[i]) {
        frame.data[start] = 0.35 * val + 156;
        frame.data[start + 1] = 0.35 * val + 118;
        frame.data[start + 2] = 0.35 * val + 48;
      }
      frame.data[start + 3] = 255;
    }
    c.putImageData(frame, 0, 0);
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, left, top, crop.width * scale, crop.height * scale);
    for (const p of points) {
      const x = left + (p.x + 0.5) * scale,
        y = top + (p.y + 0.5) * scale;
      context.beginPath();
      context.arc(x, y, 6, 0, 2 * Math.PI);
      context.fillStyle = p.label ? "#007d59" : "#ae2c53";
      context.fill();
      context.strokeStyle = "#fff";
      context.lineWidth = 1.5;
      context.stroke();
      context.beginPath();
      context.moveTo(x - 3, y);
      context.lineTo(x + 3, y);
      if (p.label) {
        context.moveTo(x, y - 3);
        context.lineTo(x, y + 3);
      }
      context.stroke();
    }
  }
  function update() {
    const measurement = BandEdits.measure(
      current.result.signal,
      current.image.width,
      draft.crop,
      draft.mask,
    );
    const before = draft.row;
    el("edit-metrics").textContent =
      `Area: ${format.format(before.area_px)} → ${format.format(measurement.area_px)} px · Integrated signal: ${format.format(before.integrated_signal)} → ${format.format(measurement.integrated_signal)}`;
    el("apply-edit").disabled =
      !draft.edited || draft.needsPreview || draft.pending || !measurement.area_px;
    el("predict").disabled = draft.pending || !draft.points.length;
    drawDraft();
  }
  function start(mode) {
    if (!selection || !current || el("run").disabled) return;
    const row = current.result.rows[selection - 1];
    draft = { mode, row, id: selection, base: current, operation };
    el("edit-title").textContent =
      (mode === "merge" ? "Merge bands · " : "Correct mask · ") + row.band_id;
    el("edit-description").textContent =
      mode === "merge"
        ? "Combine two detections in this lane under the selected band ID."
        : "Edit the visible signal inside this lane. Other band masks are protected.";
    el("apply-edit").textContent = mode === "merge" ? "Apply merge" : "Apply correction";
    el("edit-tools").hidden = mode === "merge";
    el("merge-choice").hidden = mode !== "merge";
    if (mode === "merge") {
      const select = el("other-band");
      select.replaceChildren();
      for (const [i, item] of current.result.rows.entries()) {
        if (item.lane === row.lane && i + 1 !== selection)
          select.add(new Option(item.band_id, i + 1));
      }
      if (!select.length) {
        draft = null;
        return;
      }
      const nearest = [...select.options].sort((a, b) => {
        const dist = (o) => Math.abs(current.result.rows[Number(o.value) - 1].y0 - row.y0);
        return dist(a) - dist(b);
      })[0];
      select.value = nearest.value;
    }
    el("edit-tool").value = "include";
    el("radius-label").hidden = true;
    dialog.showModal();
    resetCrop();
  }
  function position(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.floor((e.clientX - rect.left - placement.left) / placement.scale),
      y: Math.floor((e.clientY - rect.top - placement.top) / placement.scale),
    };
  }
  function inside(x, y) {
    return x >= 0 && y >= 0 && x < draft.crop.width && y < draft.crop.height;
  }
  function paintPoint(x, y) {
    const radius = Math.min(20, Math.max(0, Math.floor(Number(el("radius").value) || 0)));
    const ink = el("edit-tool").value === "paint" ? 1 : -1;
    for (let yy = y - radius; yy <= y + radius; yy++)
      for (let xx = x - radius; xx <= x + radius; xx++) {
        if (!inside(xx, yy) || (x - xx) ** 2 + (y - yy) ** 2 > radius * radius) continue;
        const i = yy * draft.crop.width + xx;
        if (draft.blocked[i]) continue;
        draft.strokes[i] = ink;
        draft.mask[i] = ink > 0;
        draft.edited = true;
      }
  }
  canvas.onpointerdown = (e) => {
    if (!draft || draft.mode === "merge" || draft.pending || e.button !== 0) return;
    const { x, y } = position(e);
    if (!inside(x, y)) return;
    const tool = el("edit-tool").value;
    if (tool === "include" || tool === "exclude") {
      if (tool === "include" && draft.blocked[y * draft.crop.width + x]) {
        el("edit-status").textContent =
          "This pixel belongs to another band. Use Merge bands to combine detections.";
        return;
      }
      draft.points.push({ x, y, label: tool === "include" ? 1 : 0 });
      draft.needsPreview = true;
      el("edit-status").textContent =
        `${draft.points.length} point(s) placed. Preview with MobileSAM to update the mask.`;
    } else {
      canvas.setPointerCapture(e.pointerId);
      stroke = { x, y };
      paintPoint(x, y);
    }
    update();
  };
  canvas.onpointermove = (e) => {
    if (!stroke || !draft) return;
    const { x, y } = position(e);
    if (!inside(x, y)) return;
    const steps = Math.max(Math.abs(x - stroke.x), Math.abs(y - stroke.y));
    for (let i = 1; i <= steps; i++)
      paintPoint(
        Math.round(stroke.x + ((x - stroke.x) * i) / steps),
        Math.round(stroke.y + ((y - stroke.y) * i) / steps),
      );
    stroke = { x, y };
    update();
  };
  canvas.onlostpointercapture = () => {
    stroke = null;
  };
  el("predict").onclick = async () => {
    const session = draft,
      crop = session.crop;
    session.pending = true;
    update();
    el("edit-status").textContent =
      "Running MobileSAM locally. The first preview loads the model and encodes this crop…";
    try {
      const { row, points } = session;
      let x0 = row.x0 - crop.left,
        y0 = row.y0 - crop.top,
        x1 = row.x1 - 1 - crop.left,
        y1 = row.y1 - 1 - crop.top;
      for (const p of points.filter((p) => p.label)) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
      const box = [
        [Math.max(0, x0 - 1), Math.max(0, y0 - 1)],
        [Math.min(crop.width - 1, x1 + 1), Math.min(crop.height - 1, y1 + 1)],
      ];
      const mask = await MobileSAM.predict(
        crop,
        points.map((p) => [p.x, p.y]),
        points.map((p) => p.label),
        box,
      );
      if (draft !== session || draft.crop !== crop) return;
      for (let i = 0; i < mask.length; i++) {
        if (session.blocked[i]) mask[i] = 0;
        else if (session.strokes[i]) mask[i] = Number(session.strokes[i] > 0);
      }
      session.mask = mask;
      session.edited = true;
      session.needsPreview = false;
      el("edit-status").textContent =
        "MobileSAM preview ready. Inspect the outline, then apply or refine it.";
    } catch (error) {
      if (draft === session && draft.crop === crop)
        el("edit-status").textContent =
          "MobileSAM could not preview this mask. " +
          error.message +
          " Reset draft to use the brush.";
    } finally {
      if (draft === session && draft.crop === crop) {
        draft.pending = false;
        update();
      }
    }
  };
  el("apply-edit").onclick = () => {
    if (
      !draft ||
      el("apply-edit").disabled ||
      current !== draft.base ||
      operation !== draft.operation
    )
      return;
    const { mode, id, other, crop, mask } = draft;
    const edit =
      mode === "merge"
        ? BandEdits.merge(current.result, id, other)
        : BandEdits.replace(current.result, current.image.width, id, crop, mask);
    previousEdit = { result: current.result, id };
    current.result = edit.result;
    dialog.close();
    table();
    setSelected(edit.id);
    el("status").textContent = "Edit applied · CSV updated";
  };
  el("undo").onclick = () => {
    if (!current || !previousEdit || el("run").disabled) return;
    const previous = previousEdit;
    previousEdit = null;
    current.result = previous.result;
    table();
    setSelected(previous.id);
    el("status").textContent = "Last edit undone";
  };
  el("correct").onclick = () => start("correct");
  el("merge").onclick = () => start("merge");
  el("edit-tool").onchange = () => {
    el("radius-label").hidden = !["paint", "erase"].includes(el("edit-tool").value);
  };
  el("other-band").onchange = resetCrop;
  el("clear-edits").onclick = resetCrop;
  el("cancel-edit").onclick = () => dialog.close();
  el("show-mask").onchange = drawDraft;
  dialog.onclose = () => {
    if (!dialog.open) {
      draft = null;
      stroke = null;
    }
  };
  new ResizeObserver(drawDraft).observe(canvas);
})();
