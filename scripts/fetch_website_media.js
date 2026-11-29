#!/usr/bin/env node
// Downloads the public website's images, video and PDFs from the OLD site
// (WordPress on Bluehost) into website/static/wp-content/uploads, so the app
// can serve them once the domain moves (owner, 2026-11-29). See website.js.
//
// RUN THIS ON THE APP SERVER BEFORE THE DOMAIN MOVES, then rebuild the
// container. After the move, godwinsfamilycarellc.com is the app, so the old
// copy can only be reached through WEBSITE_MEDIA_SOURCE (for example the
// Bluehost temporary URL).
//
//   node scripts/fetch_website_media.js            # fetch what is missing
//   node scripts/fetch_website_media.js --check    # list what is missing, fetch nothing
//
// Safe to re-run: a file already on disk is skipped. Exits non-zero if any
// file could not be fetched, so it can gate a deploy.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'website');
const SOURCE = (process.env.WEBSITE_MEDIA_SOURCE || 'https://godwinsfamilycarellc.com').replace(/\/+$/, '');
const check = process.argv.includes('--check');

async function main() {
  const list = fs.readFileSync(path.join(ROOT, 'media-manifest.txt'), 'utf8')
    .split('\n').map(s => s.trim()).filter(s => s.startsWith('/wp-content/uploads/') && !s.includes('..'));
  let have = 0, got = 0; const failed = [];
  for (const p of list) {
    const dest = path.join(ROOT, 'static', p);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { have++; continue; }
    if (check) { failed.push(`${p} (missing)`); continue; }
    try {
      const r = await fetch(SOURCE + encodeURI(decodeURI(p)), { redirect: 'follow' });
      if (!r.ok) { failed.push(`${p} (HTTP ${r.status})`); continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      got++;
    } catch (e) {
      failed.push(`${p} (${e.message})`);
    }
  }
  console.log(`Website media: ${list.length} listed, ${have} already here, ${got} fetched, ${failed.length} ${check ? 'missing' : 'failed'}.`);
  for (const f of failed) console.log('  ' + f);
  process.exit(failed.length ? 1 : 0);
}
main();
