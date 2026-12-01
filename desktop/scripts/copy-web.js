const fs = require('fs');
const path = require('path');

const srcDir = path.resolve(__dirname, '..', '..', 'public');
const destDir = path.resolve(__dirname, '..', 'www');

if (!fs.existsSync(path.join(srcDir, 'WEB', 'index.html'))) {
  throw new Error(`Missing source web player in ${srcDir}/WEB/index.html`);
}

fs.rmSync(destDir, { recursive: true, force: true });
fs.cpSync(srcDir, destDir, { recursive: true });

if (!fs.existsSync(path.join(destDir, 'WEB', 'index.html'))) {
  throw new Error(`Failed to stage WEB/index.html into ${destDir}`);
}

console.log('Copied full Livefy IPTV portal and web player bundle to', destDir);
