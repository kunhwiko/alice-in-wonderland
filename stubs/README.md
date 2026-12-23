# Stand-ins

Kokoro (Alice's voice) runs on `@huggingface/transformers`, which brings two
packages Wonderland never uses. `package.json` swaps them for these empty
stand-ins through `overrides`:

- **sharp**: image processing. transformers.js imports it at startup even when
  no image is ever processed, and the real one carries native libraries with
  open security advisories. This one throws if anything calls it.
- **onnxruntime-web**: the in-browser runtime, about 90 MB. Kokoro runs in the
  server on `onnxruntime-node`, so this one is never loaded.

If a later transformers.js release really needs either, this is where to look.
