# InkTab

**Herculaneum ink detection in a browser tab.** Open the page, pick a published segment or paste a link to your own mesh, and press *Find ink*. There is no Python, CUDA or download step: CT streams from the open data bucket, the sheet is flattened in JavaScript, and the ink model runs on your own GPU through WebGPU.

![InkTab after reading a published segment of PHerc. 211](docs/inktab.jpg)

*A published segment of PHerc. 211, read on a laptop in under six minutes. Above: InkTab. Below: the map published by the Vesuvius Challenge (CC BY-NC 4.0), which the page loads for comparison. Pearson r = 0.949.*

## Does it give the same answer as the official pipeline?

Close to it, on every scroll I could test.

**Against published maps.** Same mesh, same CT volume, same model. The window is the 1800 × 1800 px (about 16 mm) with the most ink in the published map.

| Scroll | Model | Pearson r |
|---|---|---|
| PHerc. 846B | Reader V3 | 0.969 |
| PHerc. 343 | Argus V3 | 0.967 |
| PHerc. 306B | Argus V3 | 0.962 |
| PHerc. 800 | Argus V3 | 0.962 |
| PHerc. 9B | Argus V3 | 0.955 |
| PHerc. 814 | Argus V3 | 0.942 |
| PHerc. 841 | Argus V3 | 0.942 |
| PHerc. 211 | Argus V3 | 0.932 |
| PHerc. 1447 | Argus V3 | 0.889 |

![Five scrolls, published maps above, InkTab below](docs/five_scrolls.png)

*The windows from five of these scrolls. Above: maps published by the Vesuvius Challenge (CC BY-NC 4.0). Below: InkTab. Same grey scale, nothing retouched. Grey areas have no mesh or no CT.*

The reference for PHerc. 846B is the raw Reader V3 output [published by brkzak](https://github.com/brkzak/Pherc0846B_submission); the rest are the project's own maps from the bucket. For each scroll I took the first segment listed whose window has CT under at least half of it. That skipped two segments of PHerc. 1447, which lie mostly outside the scan. The PHerc. 1447 window that remained is almost blank (0.1% ink), so its r says little. PHerc. 343P is missing because its volume has no compressed copy.

**Against ink labels.** the project publishes ink labels for three PHerc. 841 segments. ROC AUC over the supervision mask, every third pixel in each direction, whole segments, Argus V3, 192 px tile stride like the published maps:

| Segment | InkTab | Published map |
|---|---|---|
| 20260220213127 | 0.917 | 0.921 |
| 20260220214732 | 0.850 | 0.851 |
| 20260221022814 | 0.853 | 0.848 |

You can repeat this yourself. Choose *Published segments*, pick one and press *Find ink*: InkTab loads the published map for the same model, shows it next to its own, and prints the correlation when it finishes.

## Use it

1. Open the hosted page, or `index.html`, in a current Chrome or Edge.
2. Choose where the sheets come from:
   - **ATLAS-15k patches**: 14,678 traced patches on 28 scrolls. Single patches are read out of the 8.6 GB dataset with range requests.
   - **Published segments**: segments in the bucket with a mesh on a 7–11 µm scan that has a compressed copy, listed live.
   - **tifxyz from links**: any public folder with `x.tif`, `y.tif`, `z.tif` and `meta.json`. Paste one link per line to read many meshes in a row, or paste a GitHub folder and every tifxyz mesh inside it is read.
   - **tifxyz from my computer**: select the same four files. They are not uploaded anywhere.
3. Press **Find ink**. Maps fill in tile by tile, and you can stop at any time.
4. **Save ink map (PNG)** writes one pixel per voxel on the mesh grid. **Save scores (CSV)** lists every sheet.

### Reading a whole folder of meshes

Paste a GitHub folder, for example `https://github.com/pscamillo/vesuvius-eligible-meshes/tree/main/meshes/PHerc0211`. InkTab reads the meshes one after another, keeps each full-size ink map as a PNG link, skips meshes that fail, and at the end sorts them by how one-sided the ink is. Keep the tab in front: browsers slow down hidden tabs.

### Letters from PHerc. 358

![PHerc. 358, published map above, InkTab below](docs/pherc0358_comparison.png)

*PHerc. 358, mesh `PHerc0358_siteB_X5` and Reader V3, one pass. Above: the map published by the [Greek Library team](https://github.com/l-pommeret/PHerc0358-first-letters), who found and read these letters. Below: the same area from InkTab, with the same grey scale. Upper image by The Greek Library Team, CC BY-NC 4.0, cropped. Pearson r = 0.946 over 5.7 million unannotated pixels.*

To repeat the picture above, choose *tifxyz from links*, pick Reader V3 and paste:

```
https://raw.githubusercontent.com/l-pommeret/PHerc0358-first-letters/main/submissions/03_2026-11-11_X5/PHerc0358_siteB_X5.tifxyz
```

Timings on a laptop with an Apple M3 Pro chip, one depth: a PHerc. 800 segment (2240 × 2160 px) took 80 seconds and 125 MB, the PHerc. 211 segment above (6000 × 1720 px) between 4.3 and 5.6 minutes and 305 MB. With other scans running, 16 ATLAS-15k patches took 154 seconds and 252 MB, and the PHerc. 358 mesh 8.4 minutes and 443 MB.

## Rough meshes: read more than one depth

Automatic meshes drift a few voxels above or below the written surface, and the ink models see only 17 layers. Under *Depth*, InkTab can read each tile at five or seven depths, 2 voxels apart, and average the results. It is slower in proportion.

I measured this on the three labelled PHerc. 841 segments, with the published meshes and with the same meshes pushed off the surface by smooth waves of known size. Mean ROC AUC over the supervision mask, Argus V3:

| Mesh | 1 depth | 3 depths | 5 depths | 7 depths |
|---|---|---|---|---|
| As published | 0.873 | 0.877 | **0.880** | 0.878 |
| 3 voxels RMS off | 0.851 | 0.858 | 0.863 | **0.865** |
| 5 voxels RMS off | 0.804 | 0.825 | 0.835 | **0.843** |

At 5 voxels, seven depths win back more than half of what the drift cost. Real drift is less tidy than these waves, so treat the table as a guide. Only tiles with labels were read, in the written layer order.

**On a mesh that already sits on the ink, keep one depth.** I repeated the test on the eight windows of [OneSheet Bench](https://github.com/praysimanjuntak/onesheet) by Pray Apostel (four scrolls, 15.7 million labelled positions), with the comparison fixed beforehand. The score is the blank papyrus called ink when 80% of the ink is found, so lower is better. Windows are averaged within a scroll, then the four scrolls equally.

| Reader | 1 depth | 3 depths, 2 voxels apart | Scrolls improved |
|---|---|---|---|
| Argus V3 | **17.2%** | 17.4% | 2 of 4 |
| Reader V3 | 20.0% | **19.8%** | 3 of 4 |

On PHerc. 846B more depths clearly hurt Argus V3: 11.0% with one, 12.6% with five, 14.3% with seven. With the mesh moved 2 or 4 voxels off, three depths were better than one in 24 of 26 cases, so they are insurance against a misplaced mesh and not a better reading. Reader V5, which finds the depth itself, has 14.8% on the same windows in its [published test](https://github.com/praysimanjuntak/onesheet/blob/main/docs/ink.md#reader-v5).

In two 1500 px windows read with the released page in both layer orders, seven depths also cut the false ink in the wrong order, from 3.6% to 1.2% of the area and from 10.2% to 6.7%.

Two other ideas were not worth adding. Averaging the four ink models gave 0.877 at best, against 0.873 for Argus V3 alone. Weighting depths by local contrast gave 0.853 on the 5-voxel case, only 0.01 above plain averaging.

## Reader V5

[Reader V5](https://github.com/DomRusso2/reader-v5) by Domenico Russo reads 21 layers and finds the depth of the ink itself, so the *Depth* menu is switched off for it. Pick it under *Ink model*. The page loads his weights (129 MB) straight from his Hugging Face page, checks that the file is the published one, and never runs any code from it.

Browsers are slow at 3D convolutions, so InkTab does the same sums as 2D ones, with neighbouring layers stacked as channels. On a test tile this cut the time from 19 s to 2.7 s.

I checked it in Chrome on five of the eight windows of OneSheet Bench, at least one from each of its four scrolls, in the written layer order. The score is the blank papyrus called ink when 80% of the ink is found:

| Window | Scroll | In the browser | [Published](https://github.com/praysimanjuntak/onesheet/blob/main/docs/ink.md#reader-v5) |
|---|---|---|---|
| `ec_11_994172024_19_22` | PHerc. 306B | 6.62% | 6.64% |
| `w074_retraced` | PHerc. 306B | 4.67% | 4.67% |
| `20260220214732` | PHerc. 841 | 31.58% | 31.57% |
| `w058` | PHerc. 1447 | 20.24% | 20.22% |
| `z11_hand_strokes_v1` | PHerc. 846B | 6.47% | 6.48% |

A 384 px tile takes 3 to 4 seconds per layer order on an Apple M3 Pro, about 10 times as long as Argus V3 for the same area, and 8 to 10 seconds on an NVIDIA GTX 1660 Ti. Keep the tab in front during long runs: Chrome can unload a background tab, and the run is then lost. If the graphics card runs out of memory, the page says so.

## Every sheet is read twice

The model also reads each sheet with its layers reversed. Real ink sits on one side of the papyrus, so it should show in one order only. On the PHerc. 358 sheet, 2.9% of the area is above 0.7 in one order and 0.0% in the other.

This matters because the models draw convincing strokes on scrolls where nobody has found text. On 739 patches (105 cm²) of PHerc. 1218, the best patches in the reversed order looked as letter-like as the best in the true order.

**Limits.** On small patches the comparison is often undecided. PHerc. 211 has known text, yet 70 of its patches split 12 to 12. Treat a tie as no evidence, not as proof that there is no ink.

Pixels where the CT is empty are left out. On those borders the models paint solid black bars that are not ink.

## How it works

| Step | In the browser |
|---|---|
| CT | Zarr v3 shards of 64³ `vc-delta3d` chunks, fetched with merged range requests across the bucket's hostnames, decoded by the WebAssembly decoder the project ships with its own viewer. On a 64³ block I compared, the result was identical to the raw volume. |
| Mesh | A small built-in TIFF reader: strips or tiles, uncompressed, LZW or Deflate. It matched `tifffile` exactly on 26 test variants. |
| Surface | tifxyz grid or ATLAS-15k patch, smoothed normals, trilinear sampling, 17 layers at native resolution |
| Normalisation | The robust-MAD step used by `ink_9um`. Within 6 × 10⁻⁸ of NumPy on test data. |
| Model | Public [INT8 ONNX exports](https://huggingface.co/archie-fox/vesuvius-lite-onnx). Their quantisation nodes are removed in memory, so plain floating-point convolutions run on WebGPU: 144 ms per 256 × 256 tile instead of 9.5 s on one WebAssembly CPU thread. |
| Output | 256 px tiles, 128 px stride, Hann blending, both layer orders |

The weights stay rounded to 8 bits, so maps are close to the original checkpoints but not identical.

## What I tried that did not work

I tested moving mesh points along their normals onto the project's m7 surface prediction before reading. On the three labelled PHerc. 841 segments it raised the share of points touching the predicted sheet from about 44% to 82%, but the AUC went from 0.917 to 0.919, from 0.850 to 0.781, and from 0.853 to 0.842. On these meshes, touching the predicted sheet more often did not mean reading more ink, so InkTab uses the mesh as given.

## Models and data

- Models: Argus V3 (ruiconte), Reader V3 and Reader V4 (DomRusso2), `ink_9um` (Vesuvius Challenge), all through vesuvius-lite-onnx by archie-fox (MIT).
- [KALAMOS S](https://huggingface.co/andreashad/kalamos-s) (AndreasHad04, MIT): two planar nets in one int8 file of 70 MB, loaded from its author's page.
- Reader V5 (DomRusso2): code MIT, weights CC BY-NC 4.0, loaded from its author's page. `v5/` holds the shape of the network, derived from that code, and no weights.
- Surfaces: [ATLAS-15k](https://huggingface.co/datasets/Qualzz20/ATLAS-15k) by Qualzz20 (CC BY-NC 4.0).
- CT, published segments, ink maps and labels: Vesuvius Challenge open data (CC BY-NC 4.0).
- PHerc. 846B mesh and reference output: [brkzak](https://github.com/brkzak/Pherc0846B_submission).

InkTab is MIT licensed. It was built with Claude (Anthropic) as a coding assistant.

If you see letters on a scroll from the First Letters list, tell the Vesuvius Challenge before you post them anywhere. Their rules ask for this.
