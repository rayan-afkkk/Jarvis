'use strict';
// Copies the few ONNX Runtime Web files the wake word needs into the app (runs after npm install),
// so the installer ships ~14 MB instead of the whole 130 MB package.
const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', 'node_modules', 'onnxruntime-web', 'dist');
const to = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'ort');
const FILES = ['ort.wasm.bundle.min.mjs', 'ort-wasm-simd-threaded.wasm'];

if (!fs.existsSync(from)) {
  console.warn('vendor-ort: onnxruntime-web is not installed; the "Hey Jarvis" wake word will be unavailable.');
  process.exit(0);
}
fs.mkdirSync(to, { recursive: true });
for (const f of FILES) fs.copyFileSync(path.join(from, f), path.join(to, f));
const lic = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'].map((f) => path.join(from, '..', f)).find((f) => fs.existsSync(f));
if (lic) fs.copyFileSync(lic, path.join(to, 'LICENSE'));
console.log(`vendor-ort: copied ${FILES.length} files to ${path.relative(process.cwd(), to)}`);
