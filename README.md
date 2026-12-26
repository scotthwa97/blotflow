# Blotflow

**Western blot analysis with interactive mask correction.** A bubble can interrupt a band so completely that it looks like two objects. Blotflow assigns both fragments a single band ID and measures the signal over the visible pixels. The missing region stays out of the sum.

[Download the offline demo](https://github.com/scotthwa97/blotflow/releases/download/v0.1.0/Blotflow-offline.zip) · [Explore the Jupyter notebook](blotflow.ipynb) · [Read the regression tests](tests/bands.cjs)

![The browser workbench shows seven bands in three lanes. The two orange fragments in lane one share the ID L1-B2.](docs/workbench.png)

## Try it in Chrome

Extract the demo ZIP and open `Blotflow/index.html`. From a clone, open [app/index.html](app/index.html). The demo includes the model weights and runs offline. Images stay in the browser.

1. **Inspect the gap.** Switch between **Raw** and **Overlay**. In the lower band of lane 1, both fragments are selected together. The table has one row for `L1-B2`.
2. **Correct the outline.** Choose **Correct mask**. Place an **Include point** on each fragment and an **Exclude point** in the gap. Select **Preview with MobileSAM**, inspect the proposed area and intensity, then apply or cancel. Use the brush for pixel-level changes.
3. **Try a counting error.** Choose **Try split-band example** at the bottom of the page. This deliberately gives the fragments separate IDs. Choose **Merge bands** and **Apply merge**. The count returns from eight to seven, and the gap stays empty.

**Export CSV** saves one row per accepted band, including lane, bounding coordinates, visible area, mean signal, and integrated signal. **Undo edit** restores the previous result. Running automatic analysis again replaces manual edits.

<details>
<summary>View the MobileSAM preview with two positive prompts and one negative prompt</summary>

![The proposed band mask covers the two fragments around the excluded gap. The dialog previews area and signal before acceptance.](docs/correction.png)

</details>

## How it works

| Step | Implementation |
| --- | --- |
| Estimate background | A vertical running median estimates local background in each lane. The detector scales contrast using a robust estimate of pixel noise. |
| Identify visible signal | A logistic regression model uses pixel contrast, horizontal mean contrast, and local patch contrast. The notebook fits the four coefficients on synthetic lanes. The browser loads the fitted weights. |
| Assign band IDs | Each lane is processed independently. Consecutive rows with enough foreground support form a band, even when the signal is interrupted horizontally. An unsupported row separates adjacent bands. |
| Refine a mask | A pretrained MobileSAM encoder processes the selected crop. The decoder uses the band box and user points to propose a new mask. A web worker caches the crop embedding for subsequent prompts. |
| Quantify | The app sums positive background-corrected signal at the accepted mask pixels using the input intensity scale. A merge takes the union of the selected masks. |

The detector and the editor serve different purposes. A merge changes which pixels belong to the same band. A mask correction can change which pixels enter the measurement.

## Reproduce the checks

Run the JavaScript tests with Node.js from the repository root. They use built-in modules.

```sh
node tests/bands.cjs
```

To reproduce the model fit and run the Python checks, install the notebook dependencies in a Python environment and select **Run All** in JupyterLab.

```sh
python -m pip install -r requirements.txt
python -m jupyterlab blotflow.ipynb
```

![The notebook compares the raw synthetic exposure with the seven individually labeled masks.](docs/band-masks.png)

| Synthetic check | Expected result |
| --- | --- |
| Interrupted rectangular band | One ID and an exact intensity reduction equal to the removed signal |
| Browser demo, stored 16-bit fixture | All seven areas and integrated signals match reference measurements from the Python implementation |
| Split and re-merge of `L1-B2` | The full label map is restored, including 317 visible pixels and 71,209 integrated signal units for that band |
| Three held-out synthetic seeds | Each band exceeds 0.85 intersection over union with its reference mask in the notebook |

The browser demo uses a 16-bit integer copy of the simulated exposure. The notebook also works with floating-point simulations, so its displayed measurements can differ slightly.

## Using your own image

Open an upright, cropped PNG, JPEG, or single grayscale TIFF. Set the lane count, approximate band height, and polarity. Use **Custom lane bounds** for uneven spacing. The browser accepts up to 4 megapixels and preserves native grayscale values for supported 16-bit PNG and TIFF files.

This is a research prototype evaluated on synthetic examples. Accuracy on labeled experimental blots remains unmeasured. Touching or tilted bands, faint fragments, and misplaced lane boundaries can change the count. Inspect the overlay before interpreting the measurements. Signal lost to a bubble cannot be recovered from the visible pixels.

## Code and model credits

- [Segmentation and measurement](app/analysis.js) · [Image decoding](app/images.js) · [Mask editing and merging](app/corrections.js)
- [MobileSAM inference](app/sam.js) · [Interactive editor](app/editor.js)
- [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) using the [ONNX export by moonbox-dev](https://huggingface.co/moonbox-dev/MobileSAM-ONNX/tree/b9c04f7aa9855152521728def8ac956f8746ed03/fp16) and [ONNX Runtime Web](https://github.com/microsoft/onnxruntime). The bundled versions, model checksums, licenses, and notices are in [app/mobilesam](app/mobilesam/SOURCES.txt).
