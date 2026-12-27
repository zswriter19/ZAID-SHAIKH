'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_SRC = path.join(ROOT, 'public');
const ADMIN_SRC = path.join(ROOT, 'admin');
const DIST = path.join(ROOT, 'dist');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Clean & rebuild dist/
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 1. Copy public/ -> dist/
copyDir(PUBLIC_SRC, DIST);

// 2. Copy admin/ -> dist/admin/
copyDir(ADMIN_SRC, path.join(DIST, 'admin'));

// 3. Add Netlify _redirects
const redirects = [
  '/admin          /admin/              301',
  '/admin.html     /admin/              301',
  '/recommendations /#/recommendations  302',
  '/post/*         /#/post/:splat       302',
  '',
].join('\n');
fs.writeFileSync(path.join(DIST, '_redirects'), redirects, 'utf8');

// 4. Add Netlify _headers (security + keep admin out of Google Search)
const headers = [
  '/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '',
  '/admin/*',
  '  X-Robots-Tag: noindex, nofollow',
  '',
].join('\n');
fs.writeFileSync(path.join(DIST, '_headers'), headers, 'utf8');

// 5. Add robots.txt
const robots = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /admin/',
  '',
].join('\n');
fs.writeFileSync(path.join(DIST, 'robots.txt'), robots, 'utf8');

console.log('Built Netlify bundle in dist/:');
console.log('  - dist/index.html        (Public site)');
console.log('  - dist/admin/index.html  (Admin operator studio)');
console.log('  - dist/_redirects, dist/_headers, dist/robots.txt');
