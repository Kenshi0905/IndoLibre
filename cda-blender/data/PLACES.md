# CDA business names

The [review file](places.json) is the only source of business names for these new shopfronts. The source locations are public business listings. The shop models, display windows, lettering and shelf layouts are artistic interpretations. An accepted match is a nearby, independently corroborated establishment. It does not establish which door it occupies today, what it sells today or whether the exact fascia is authentic.

## Coverage

[The generated audit](../qa/places.json) distinguishes the two layers.

| Layer | Coverage in this snapshot |
| --- | --- |
| CDA Blender stores | 1,020 active shopfronts with 16 individually named businesses and 1,004 descriptive boards |
| Underlying map | 48 existing named OpenStreetMap displays inside the planning polygon, including 22 wall signs, 9 kiosks and 17 separate markers |
| Additional atlas entries | 106 original seeds removed from the active CDA set or handled by the separate Dr Tonpe strip |

The 16 matched wall centres are 0.599–5.714 m from the listed points. Their sectors in the audit follow the local rendering styles from the nearest district centre. Postal sectors can differ. Several records in the base map refer to related parts of a campus or share a name. Counts here measure signs, not unique business owners or complete listings for a sector. Six personal-name records were excluded from the audit of the base layer. Existing physical POIs already occupy their own map positions and must not be copied onto an adjacent building.

The [named signs preview](../qa/places.png) and [sample category signs](../qa/signs.png) show the atlas lettering. Unmatched shops use broad descriptions in English and Odia. These rendered categories and sample goods are procedural. No unverified trade has been attributed to a specific business.

## Evidence

- The layout and existing [OpenStreetMap](https://www.openstreetmap.org/copyright) POIs come from the installed IndoLibre road graph and visual LOD0 tiles. © OpenStreetMap contributors, available under the [Open Database License](https://opendatacommons.org/licenses/odbl/). The region follows the local planning polygon in [the CDA layout](../../scripts/world/cda_layout.py). Each retained base label links to its source node or way.
- Additional points come from [Overture Maps Foundation](https://docs.overturemaps.org/attribution/), Places release [2026-12-16.0](https://stac.overturemaps.org/2026-12-16.0/places/place/collection.json), [partition 14](https://stac.overturemaps.org/2026-12-16.0/places/place/00014/00014.json). Source credits include Meta, Microsoft and PinMeTo under [CDLA Permissive 2.0](CDLA-Permissive-2.0.txt), and AllThePlaces under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Each reviewed record retains its Overture ID, confidence and source licences. The source confidence is a listing indicator, not a probability of an exact façade match.
- Each additional business has a separate linked public listing or official store page. For example, [Blackberrys](https://stores.blackberrys.com/blackberrys-cda-sector-6-cuttack-8665/Products), [Domino's Pizza](https://www.dominos.co.in/store-location/cuttack/cda-sector-10-cuttack-orissa/menu) and [Mio Amore](https://odisha.mioamoreshop.com/store-locator) have corroborating branch records. Some directories can share upstream data. The evidence supports business or branch identity. It is not an independent ground survey.
- The one-time review queried the bounding box from 85.779°E to 85.856°E and 20.467°N to 20.495°N in that partition. It excluded records marked closed. No phone, email, social media contact, practitioner name or personal address is needed in the reviewed input. Other providers and ambiguous centroids were excluded. No external photos, screenshots or brand logos appear on the boards.

## Adding a reviewed site

1. Locate the seed in [the sign map](../qa/sign-map.json) using the coordinates in metres. Check that its row belongs to a live part in `layout.json`. The keys in that map start with `sign`. Use only the numeric portion as the seed.
2. Add one object to [places.json](places.json). Copy the structure of an existing row. Use the public trading name, category and WGS84 `lat`, `lon` from the listed point. The category must exist in `storeTypes` in [places.mjs](../src/places.mjs). The optional coordinate pair `x`, `z` in world metres takes precedence over latitude and longitude.
3. Include a separate HTTPS `evidence` URL and a brief `note` describing the public location that was checked. For a different, documented point source, replace the entire `overture` object with `source` containing the HTTPS point-record URL, on a different host from the evidence page. Record the provider and its attribution here. Use a source suitable for redistribution.
4. Reject generic geocoding centres, duplicate or ambiguous pins, contradictory locality information, closed premises, personal names and contact details before adding the record. A source confidence below 0.55 is excluded for Overture. The build also requires the correct nearest shop, a gap greater than 1.2 m to the next matching wall centre, a distance under 6 m, no intervening road centreline, no existing OSM point within 8 m, and lateral alignment within half the frontage plus 1.55 m. A business point must project less than 4.5 m out toward the road. Do not adjust a source point to get a match.
5. Run `node src/art.mjs` from the CDA directory for the atlas and validation report. Use the existing [rebuild script](../Rebuild.ps1) to regenerate the model libraries and web cells before release. Check the named preview for clipping and the street view for plausible placement.

The original slot memberships are stored in [sign-cells.json](sign-cells.json). The material area and four shared road plates are fixed. The first eight individual names use unused sign rectangles. Further names reclaim the least-used category rectangles, moving their former occupants to other boards of the same category. A verified name is never printed on a shared group. The named merchandise texture lookup is stored in `assets/shop-stock.json`. The generated list of affected parts is relative to the original category layout, so use a full model rebuild when removing or rearranging names.
