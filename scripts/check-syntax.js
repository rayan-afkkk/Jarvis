'use strict';
// Parses every JS file under src/ so syntax errors fail CI before packaging.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', 'src');
let failed = 0;
let count = 0;

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith('.js')) {
      count++;
      try {
        new vm.Script(fs.readFileSync(full, 'utf8'), { filename: full });
      } catch (err) {
        failed++;
        console.error(`✗ ${path.relative(root, full)}: ${err.message}`);
      }
    }
  }
}

walk(root);
if (failed) {
  console.error(`${failed} of ${count} files have syntax errors`);
  process.exit(1);
}
console.log(`✓ ${count} files parsed`);
