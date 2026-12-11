/**
 * Tạo gói bản vá siêu tốc app-patch.json (~50 KB) thay vì phải build & upload file .exe 71 MB!
 * Chạy: node make-patch.js
 * Sau đó upload file dist/app-patch.json lên GitHub Release mới (tag v1.7.2, v1.7.3...)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const rendererDir = path.join(__dirname, 'renderer');
const outDir = path.join(__dirname, 'dist');
fs.mkdirSync(outDir, { recursive: true });

const files = {};
for (const name of fs.readdirSync(rendererDir)) {
  const full = path.join(rendererDir, name);
  if (fs.statSync(full).isFile()) {
    files[name] = fs.readFileSync(full, 'utf8');
  }
}

const patch = {
  version: pkg.version,
  createdAt: new Date().toISOString(),
  files
};

const outPath = path.join(outDir, 'app-patch.json');
fs.writeFileSync(outPath, JSON.stringify(patch), 'utf8');
const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`[OK] Đã tạo gói cập nhật siêu tốc: ${outPath} (${kb} KB, v${pkg.version})`);
