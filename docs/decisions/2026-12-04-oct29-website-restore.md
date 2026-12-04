# 2026-12-04 Restore four website pages from the Oct 29 2026 backup

**Owner request:** "We need to have installed the october 29th website that has the most recent website."

## What was wrong
The Nov 30 website cutover copied the public pages from a WordPress restore that predated the custom page templates. The Oct 29 2026 Bluehost backup holds the real pages as hello-elementor theme templates (`page-*.php`). Comparing each app page's text with its Oct 29 template showed:

| App page | Oct 29 template | Before |
|---|---|---|
| /about | page-gfc-about-3.php | 33 of 62 lines |
| /careers | page-careers.php | 2 of 41 lines |
| /careers/nurse-practitioner | page-careers-np-primary-care.php | 4 of 45 lines (old C&P-only 1099 page) |
| /careers/nurse-practitioner-behavioral | page-careers-np-pmhnp.php | 20 of 40 lines |

Home, LPN, collaborating physician, the apply page and the Community Care Liaison page already matched. The two caregiver pages (pca-student, pca-experienced) are restored in PR #404 and are left to it.

## What changed
- Each page keeps the app's own header, footer and `<main>` tag; only the content inside `<main>` is replaced with the template body.
- Links to `https://godwinsfamilycarellc.com/...` become site-relative paths. The assessment link goes to `https://app.godwinsfamilycarellc.com/assessment`, the same as every other page. Stray Google Voice extension anchors nested inside the phone links are removed.
- The careers hub gains a Community Care Liaison card (the Oct 29 hub predates that role; its page went live with PR #402's work).
- The two NP pages get titles matching their role names.
- Every image and video the pages use is already in `website/media-manifest.txt`. No new media.
- Source templates: `/mnt/project-files/website-recovery/oct29-theme/` (md5-verified against the backup).

## Verified
Text comparison: all four pages now carry 100% of their template's text. Full suite 4384 pass, 0 fail. Rendered in Chromium at 1440 and 390 px with no page errors; the careers PCA chooser opens and links to both caregiver pages.

## Live
Merge, then rebuild the container on EC2.
