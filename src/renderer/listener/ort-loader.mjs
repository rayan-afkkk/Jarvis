// Loads ONNX Runtime (WebAssembly, single thread) for the on-device wake word.
import * as ort from '../vendor/ort/ort.wasm.bundle.min.mjs';

window.ort = ort;
window.dispatchEvent(new Event('ort-ready'));
