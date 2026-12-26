"use strict";
importScripts("analysis.js");
onmessage = ({ data }) => {
  try {
    const result = BlotModel.analyze(data.image, data.settings, data.weights);
    postMessage(result, [result.labels.buffer, result.signal.buffer]);
  } catch (error) {
    postMessage({ error: error.message });
  }
};
