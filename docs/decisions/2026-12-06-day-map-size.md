# 2026-12-06 — My Day street map: retina image capped at 700 px a side

Live log: `ValidationException 'Width' must be less than or equal to 700 when 'FileName' has value map@2x (HTTP 400)`. The page asks for 720x480. `roadRouting.fitSize()` now shrinks both sides by the same factor so neither exceeds 700 (720x480 becomes 700x466); the browser scales the image to the card.
