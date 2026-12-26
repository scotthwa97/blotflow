// The worker owns the model sessions and caches the selected crop's image embedding.
"use strict";
const MobileSAM = (() => {
  function workerMain() {
    let encoder, decoder, embedding, cachedKey, width, height, resizedWidth, resizedHeight;
    function bytes(text) {
      const raw = atob(text);
      const data = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
      return data;
    }
    const float = (values, shape) => new ort.Tensor("float32", Float32Array.from(values), shape);
    async function initialize(assets) {
      const moduleURL = URL.createObjectURL(new Blob([assets.module], { type: "text/javascript" }));
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = { mjs: moduleURL };
      ort.env.wasm.wasmBinary = bytes(assets.wasm);
      ort.env.logLevel = "error";
      const options = { executionProviders: ["wasm"] };
      try {
        encoder = await ort.InferenceSession.create(bytes(assets.encoder), options);
        decoder = await ort.InferenceSession.create(bytes(assets.decoder), options);
      } finally {
        URL.revokeObjectURL(moduleURL);
      }
    }
    async function encode(crop) {
      width = crop.width;
      height = crop.height;
      const ratio = 1024 / Math.max(width, height);
      resizedWidth = Math.max(1, Math.round(width * ratio));
      resizedHeight = Math.max(1, Math.round(height * ratio));
      const values = new Float32Array(3 * 1024 * 1024);
      // Resize gray input using pixel-centered bilinear interpolation, normalize each channel,
      // then leave bottom/right padding at zero as in SamPredictor.
      const mean = [123.675, 116.28, 103.53],
        sd = [58.395, 57.12, 57.375];
      for (let y = 0; y < resizedHeight; y++) {
        const fy = Math.max(0, Math.min(height - 1, ((y + 0.5) * height) / resizedHeight - 0.5));
        const y0 = Math.floor(fy),
          y1 = Math.min(height - 1, y0 + 1),
          dy = fy - y0;
        for (let x = 0; x < resizedWidth; x++) {
          const fx = Math.max(0, Math.min(width - 1, ((x + 0.5) * width) / resizedWidth - 0.5));
          const x0 = Math.floor(fx),
            x1 = Math.min(width - 1, x0 + 1),
            dx = fx - x0;
          const a = crop.gray[y0 * width + x0] * (1 - dx) + crop.gray[y0 * width + x1] * dx;
          const b = crop.gray[y1 * width + x0] * (1 - dx) + crop.gray[y1 * width + x1] * dx;
          const pixel = Math.round(a * (1 - dy) + b * dy);
          for (let c = 0; c < 3; c++)
            values[c * 1024 * 1024 + y * 1024 + x] = (pixel - mean[c]) / sd[c];
        }
      }
      const tensor = new ort.Tensor("float32", values, [1, 3, 1024, 1024]);
      const outputs = await encoder.run({ image: tensor });
      embedding?.dispose();
      embedding = outputs[encoder.outputNames[0]];
      tensor.dispose();
      cachedKey = crop.key;
    }
    self.onmessage = async ({ data }) => {
      try {
        if (data.assets) {
          await initialize(data.assets);
          self.postMessage({ ready: true });
          return;
        }
        if (cachedKey !== data.crop.key) await encode(data.crop);
        const points = [...data.points, ...data.box],
          labels = [...data.labels, 2, 3];
        const xy = points.flatMap(([x, y]) => [
          (x * resizedWidth) / width,
          (y * resizedHeight) / height,
        ]);
        const inputs = {
          image_embeddings: embedding,
          point_coords: float(xy, [1, points.length, 2]),
          point_labels: float(labels, [1, points.length]),
          mask_input: new ort.Tensor("float32", new Float32Array(65536), [1, 1, 256, 256]),
          has_mask_input: float([0], [1]),
          orig_im_size: float([height, width], [2]),
        };
        const outputs = await decoder.run(inputs);
        const logits = outputs[decoder.outputNames[0]].data;
        const mask = new Uint8Array(width * height);
        for (let i = 0; i < mask.length; i++) mask[i] = logits[i] > 0 ? 1 : 0;
        Object.values(outputs).forEach((t) => t.dispose());
        Object.entries(inputs).forEach(([name, t]) => {
          if (name !== "image_embeddings") t.dispose();
        });
        self.postMessage({ mask }, [mask.buffer]);
      } catch (error) {
        self.postMessage({ error: String(error.message || error) });
      }
    };
  }

  let service,
    loading,
    pending,
    queue = Promise.resolve();
  function request(message) {
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      service.postMessage(message);
    });
  }
  async function start() {
    if (!self.BlotSAMAssets) {
      await new Promise((resolve, reject) => {
        const tag = document.createElement("script");
        tag.src = "mobilesam/assets.js";
        tag.onload = resolve;
        tag.onerror = () => reject(Error("Could not load the bundled MobileSAM assets."));
        document.head.append(tag);
      });
    }
    const assets = self.BlotSAMAssets;
    const source = new Blob([assets.runtime, "\n;(", workerMain.toString(), ")();"], {
      type: "text/javascript",
    });
    const url = URL.createObjectURL(source);
    service = new Worker(url);
    service.onmessage = ({ data }) => {
      if (data.error) pending?.reject(Error(data.error));
      else pending?.resolve(data);
      pending = null;
    };
    service.onerror = (event) => {
      pending?.reject(Error(event.message || "MobileSAM worker failed."));
      pending = null;
      service.terminate();
      service = null;
      loading = null;
    };
    try {
      await request({ assets });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function predict(crop, points, labels, box) {
    const run = async () => {
      if (!loading)
        loading = start().catch((error) => {
          service?.terminate();
          service = null;
          loading = null;
          throw error;
        });
      await loading;
      return (await request({ crop, points, labels, box })).mask;
    };
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  }
  return { predict };
})();
