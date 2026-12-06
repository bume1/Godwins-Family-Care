# Real road routing and street map on My Day (Amazon Location Service)

Date: 2026-12-06. Owner: Bianca ("yes if amazon location services is free").

## What changed
- `roadRouting.js` calls Amazon Location Service v2: GeoRoutes CalculateRoutes (road miles and drive minutes per leg), OptimizeWaypoints (fastest driving order), GeoMaps GetStaticMap (street map image with numbered pins and the route line).
- My Day shows a real street map, drive time and road miles per leg, and a fastest-order proposal based on drive time.
- The proposal card lost its instruction and disclaimer text (non-admin view rule).

## Rules
- Only coordinates are sent to AWS. Pins carry numbers, never names. Amazon Location is HIPAA-eligible under the AWS BAA.
- Credentials come from the EC2 instance role. There are no keys in code or env.
- Turned on by `AWS_LOCATION_REGION`. If it is unset or a call fails, the straight-line plot and proximity order are used, labelled as such.
- A map image is served through `/api/clinical/my-day/map/:mapId`, with a random id held for 30 minutes per user and `Cache-Control: private, no-store`.
- Results are cached in memory for 10 minutes.

## Setup (owner)
- Inline IAM policy on the EC2 role: geo-routes:CalculateRoutes, geo-routes:OptimizeWaypoints, geo-maps:GetStaticMap.
- `AWS_LOCATION_REGION=us-east-1` in /opt/gfc/app.env.

## Open
- An "Accept this order" button that re-times the visits is not built yet.
