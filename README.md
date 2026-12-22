# InkTab

**Herculaneum ink detection in a browser tab.** Open the page, pick a scroll or paste a link to a mesh, and press *Find ink*. There is no Python, CUDA or download step: CT streams from the open data bucket, the sheet is flattened in JavaScript, and the ink model runs on your own GPU through WebGPU.

![PHerc. 358, published map above, InkTab below](docs/pherc0358_comparison.png)

*PHerc. 358, mesh `PHerc0358_siteB_X5` and Reader V3, one pass. Above: the map published by the [Greek Library team](https://github.com/l-pommeret/PHerc0358-first-letters), who found and read these letters. Below: the same area from InkTab, with the same grey scale. Upper image by The Greek Library Team, CC BY-NC 4.0, cropped. Pearson r = 0.946 over 5.7 million unannotated pixels.*

## Use it

1. Open `index.html` in a current Chrome or Edge, or visit the hosted page.
2. Choose where the sheets come from:
   - **ATLAS-15k patches**: 14,678 traced patches on 28 scrolls. Single patches are read out of the 8.6 GB dataset with range requests.
   - **tifxyz from a URL**: any public folder with `x.tif`, `y.tif`, `z.tif` and `meta.json`, for example on GitHub or in the bucket.
   - **tifxyz from my computer**: select the same four files.
3. Press **Find ink**. Maps fill in tile by tile, and you can stop at any time.

To repeat the picture above, choose *tifxyz from a URL*, pick Reader V3 and paste:

```
https://raw.githubusercontent.com/l-pommeret/PHerc0358-first-letters/main/submissions/03_2026-11-11_X5/PHerc0358_siteB_X5.tifxyz
```

It streamed 443 MB and took 8.4 minutes on a laptop with an Apple M3 Pro chip that was running a second scan at the same time.

![InkTab after reading 12 patches of PHerc. 841](docs/screenshot.jpg)

ATLAS-15k patches are quicker: 16 patches of PHerc. 841 took 154 seconds and 252 MB.

## Every sheet is read twice

The model also reads each sheet with its layers reversed. Real ink sits on one side of the papyrus, so it should show in one order only. On the PHerc. 358 sheet, 2.9% of the area is above 0.7 in one order and 0.0% in the other.

This matters because the models draw convincing strokes on scrolls where nobody has found text. On 739 patches (105 cm²) of PHerc. 1218, the best patches in the reversed order looked as letter-like as the best in the true order.

**Limits.** On small patches the comparison is often undecided. PHerc. 211 has known text, yet 70 of its patches split 12 to 12. Treat a tie as no evidence, not as proof that there is no ink.

## How it works

| Step | In the browser |
|---|---|
| CT | Zarr v3 shards of 64³ `vc-delta3d` chunks, fetched with range requests across the bucket's hostnames, decoded by the WebAssembly decoder the project ships with its own viewer. On a 64³ block I compared, the result was identical to the raw volume. |
| Surface | tifxyz grid or ATLAS-15k patch, smoothed normals, trilinear sampling, 17 layers at native resolution |
| Normalisation | The robust-MAD step used by `ink_9um`. Within 6 × 10⁻⁸ of NumPy on test data. |
| Model | Public [INT8 ONNX exports](https://huggingface.co/archie-fox/vesuvius-lite-onnx). Their quantisation nodes are removed in memory, so plain floating-point convolutions run on WebGPU: 144 ms per 256 × 256 tile instead of 9.5 s on one WebAssembly CPU thread. |
| Output | 256 px tiles, 128 px stride, Hann blending, both layer orders |

The weights stay rounded to 8 bits, so maps are close to the original checkpoints but not identical.

## Models and data

- Models: Argus V3 (ruiconte), Reader V3 and Reader V4 (DomRusso2), `ink_9um` (Vesuvius Challenge), all through vesuvius-lite-onnx by archie-fox (MIT).
- Surfaces: [ATLAS-15k](https://huggingface.co/datasets/Qualzz20/ATLAS-15k) by Qualzz20 (CC BY-NC 4.0).
- CT: Vesuvius Challenge open data (CC BY-NC 4.0).

InkTab is MIT licensed. It was built with Claude (Anthropic) as a coding assistant.

If you see letters on a scroll from the First Letters list, tell the Vesuvius Challenge before you post them anywhere. Their rules ask for this.
