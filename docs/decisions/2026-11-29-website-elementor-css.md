# Website: the Elementor stylesheets were missing from the media copy (2026-11-29)

- The six generated stylesheets under `/wp-content/uploads/elementor/css/` (custom-frontend and five widget sheets) were linked from every page but left out of `website/media-manifest.txt`, so `scripts/fetch_website_media.js` never copied them. On the app preview they still redirected to WordPress; after the domain moves they would 404 and the site would lose its layout.
- Added to the manifest. Re-running the fetch on the server copies just these (files already present are skipped). The hero video `607925_Healthcare_People_1920x1080.mp4` (35 MB) was listed but not on the server after the first run; the re-run retries it.
- New test: every `/wp-content/uploads/` path a page links to must be in the manifest. Uploads are gitignored, so the test does not accept a local copy as a substitute.
- `/wp-content/uploads/2025/10/footer-logo.png` was dropped from the manifest: no page or stylesheet links it, and the old site answers 404 for it too.
