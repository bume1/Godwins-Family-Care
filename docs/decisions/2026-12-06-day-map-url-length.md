# The day's street map: thin the road line so the request fits in a URL

**Date:** 2026-12-06 · **Owner report:** "the map still shows the straight line."

## What was wrong
Road miles and drive time worked live, but the street map image never drew and
My Day fell back to the relative plot. The server log read
`Day map error: SyntaxError Unexpected token '<', "<!DOCTYPE "... is not valid JSON`.

Amazon Location's GetStaticMap takes the GeoJSON overlay in the URL's query
string. A real day's road line is thousands of points, so the URL ran to tens
of kilobytes, AWS answered with an HTML error page, and the SDK failed trying
to read it as JSON.

## What changed
- `roadRouting.fitLine` rounds the line to 5 decimal places (about 1 m), drops
  repeated points, and thins it (Douglas-Peucker, tolerance doubled until it
  fits) so the URL-encoded overlay stays at or under 6,000 characters. Both ends
  and every numbered pin are always kept.
- The map error log now names the HTTP status AWS returned.

## Tests
`test/road_routing.test.js`: a 5,001-point line is thinned under the budget with
its ends and the three pins intact; a short line is sent whole. Passing the raw
line through again fails the test.
