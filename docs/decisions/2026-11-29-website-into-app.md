# The public website moves off WordPress into the app (2026-11-29)

**Owner:** "retrieve and move entirely to the app ... including proper redirect links/page tree."

## What changed
- `website.js` serves godwinsfamilycarellc.com from the app. The 19 public pages are the live Elementor pages as they rendered on 11/29, rebuilt so they no longer need WordPress (`website/pages`, CSS/JS in `website/static` at the same `/wp-content` paths).
- **New page tree.** Job pages live under `/careers/...`, the blog post under `/blog/...`, and `/visit-request-form` is now `/visit-request`. Every old WordPress path 301s to its new place (`REDIRECTS` in `website.js`). The free assessment, sales portal, command center and visit log redirect into the app. WordPress machinery (`xmlrpc.php`, `wp-json`, `wp-admin/*`, `wp-cron.php`) answers 410.
- **Host gating.** On the website host every path is the site's; anything not part of the site 301s to the app host, so a stray `/portal` link still works. On the app host nothing changes, and the whole site is previewable under `/site` before DNS moves.
- **Contact form** posts to `POST /api/website/contact`: stored in `website_contact_messages` (PHI, registered), office emailed as PHI with a vague fallback, rate-limited by hashed IP, honeypot field. Contact Form 7's own script is removed from that page.
- **Cleaned while rebuilding:** the downtime notice; Cloudflare email scrambling decoded; the old (205) 567-5855 number and the gmail/`godwinsfamilycare.com` addresses replaced with the office line and `info@`; Cloudflare's font rewrite swapped for Google Fonts; a placeholder Tag Manager snippet (`GTM-XXXXXXX`) that threw on the live site removed; the WordPress emoji loader removed.

## Must not undo
- **Images, video and PDFs are not in the repo.** `scripts/fetch_website_media.js` downloads the 69 files in `website/media-manifest.txt` onto the server. **It must run on EC2 BEFORE DNS moves**, because after the move the old copy is unreachable. The `/site` preview falls back to the live site for a missing upload; the real site has no fallback.
- `website.js` is mounted before the app's `/` route. Moving it after would serve the app login on the website's home page.
- `scripts/website/build_from_capture.py` is how the pages were generated from the browser capture; it is kept for reference and is not run by the app.

## Not ported
- The market survey page (needed a WordPress backend) redirects to `/`.
- The ROI upload page (`/gfc-upload`) redirects to `/contact`; records releases go through the app.

## Cutover (owner)
1. Merge, then on EC2: `git pull`, `node scripts/fetch_website_media.js` (then `--check` shows nothing missing), rebuild the container.
2. Check `https://app.godwinsfamilycarellc.com/site/`.
3. DNS: point the root and `www` at the app server, copying MX/SPF/DKIM/DMARC and the `app.`/`emr.` records exactly. TLS on the box must cover the root and `www`.
