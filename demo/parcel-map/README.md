# Parcel map demo (OpenLayers)

Shows an organisation's land parcels on a map in British National Grid (EPSG:27700), using the DAL mock's
land APIs:

- **Zoomed out**: one point per parcel from `/lms/organisation/{organisationId}/centroids`, clustered in the browser
  with `ol/source/Cluster`, so the counts change as you zoom. Clusters never overlap. To cluster each parcel's
  position from `/parcels/historic/{today}` instead (the 10 m square its parcelId names in its sheet), choose it in the
  side panel or add `?clusters=parcels` to the URL. That's one fewer request, as the parcel list already loads
  `/parcels`.
- **Zoomed in**: parcel geometries load one tile at a time, using `ol/loadingstrategy.tile` with a custom BNG
  `TileGrid`. Each tile is one request to `/lms/organisation/{organisationId}/geometries`, either by group or by
  bounding box (see below).

- **Parcel list**: every parcel from `/lms/organisation/{organisationId}/parcels/historic/{today}`, on the right of
  the map. Filter it by sheet and parcel ID, and click a parcel to zoom to it and select it. A parcelId is the
  parcel's position within its sheet to 10 m, so the demo can zoom to a parcel before its geometry has loaded. Once the list loads, the map fits to
  all the parcels, unless you've already moved it.

## Tiles

Choose how tiles are requested in the side panel, or with `?tiles=group` (the default) or `?tiles=bbox` in the URL.

### By group

Each tile is `/geometries?bbox=0,0,0,0&group=<group>`, which upstream caches per organisation, group and historic date.

Upstream matches a group as a sheetId prefix, and the group size is the group's length. So a parcel in sheet `SS7607`
is in `S`, `SS`, `SS7`, `SS76`, `SS760` and `SS7607`. A sheetId's digits are the easting then the northing, so most
group sizes are tall strips rather than squares. Every size lines up with the national grid, so each can be a tile:

| Group size | Group    | Tile (width × height)                                    |
| ---------- | -------- | -------------------------------------------------------- |
| 1          | `S`      | 500 km × 500 km (every square SA to SZ)                  |
| 2          | `SS`     | 100 km × 100 km                                          |
| 3          | `SS7`    | 10 km × 100 km (eastings 270–280 km)                     |
| 4          | `SS76`   | 1 km × 100 km (every sheet SS76xx)                       |
| 5          | `SS760`  | 1 km × 10 km (eastings 276–277 km, northings 100–110 km) |
| 6          | `SS7607` | 1 km × 1 km (one sheet, the default)                     |

A 4-character group is not the 10 km square (`SS70`), as real upstream responses show. Choose a size in the side
panel, or add e.g. `?groupSize=2` to the URL. With the strips, each request loads parcels well outside the view.

### By bounding box

Each tile is `/geometries?bbox=minX,minY,maxX,maxY`, with the tile's edges in EPSG:27700 metres. Any square that
divides 100 km lines up with the national grid, so there are more sizes: 100 km, 50 km, 20 km, 10 km (the default),
5 km, 2 km, 1 km and 500 m. Choose one in the side panel, or add e.g. `?tiles=bbox&tileSize=5000` (in metres) to the
URL.

A parcel comes back for exactly one tile: the one containing its centroid (the point `/centroids` returns). The left
and bottom edges count as inside the tile, and the right and top edges don't. A parcel can still spill over its
tile's edge, so in both modes the demo also loads tiles within 1 km of the view.

### Skipping empty tiles

Before loading any tiles, the demo calls `/centroids/groups?groupSize=6` once. It returns one feature for each 1 km
sheet the organisation has parcels in. A tile is only requested if one of those sheets is in it, and other tiles are
outlined as "not requested". When clusters come from `/parcels` (`?clusters=parcels`), the sheets are the parcels'
sheetIds instead, so `/centroids/groups` isn't called.

This is exact for both modes and every tile size of 1 km or more. By group, a group is a sheetId prefix. By bbox, a
parcel's centroid is in its own sheet. A 500 m tile is a quarter of a sheet, so all four tiles of a sheet with parcels
are requested, even if some are empty. If the sheets can't be loaded, every tile is requested.

## Run

1. Start the DAL mock from the repo root:

   ```sh
   npm run dev
   ```

2. Start the demo from this folder:

   ```sh
   npm install
   npm run dev
   ```

Then open the URL Vite prints. Click a cluster to zoom in, and click a parcel to select it. The side panel logs every
request.

By default the demo shows the mock's large-geometries organisation (`9300000`): 23,000 distinct, non-overlapping
fields, grouped into farms across rural England (about 49MB of geometries in total). Add `?org=…` to the URL to show
another organisation, e.g. one from `src/factories/id-lookups.js`.

## Data sources

The browser only ever calls the Vite dev server, which forwards requests to the chosen source. This avoids CORS (the
mock doesn't send CORS headers), and any API key stays on the dev server.

| Source                           | Browser path    | Forwarded to                                                   |
| -------------------------------- | --------------- | -------------------------------------------------------------- |
| Local DAL mock (default)         | `/local-mock/…` | `${MOCK_URL}/…`                                                |
| DAL mock proxy (`?source=proxy`) | `/mock-proxy/…` | `${KITS_INTERNAL_URL}/…`, with `email` and `x-api-key` headers |

The settings are read from the environment, the repo's `.env` or this folder's `.env.local`. Only these four are read,
and they stay on the dev server. The KITS settings use the same names and defaults as `test/contract/check-schema.sh`.

| Variable            | Default                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `MOCK_URL`          | `http://localhost:3001/extapi` (the mock's `npm run dev`; use port 3100 for Docker)                            |
| `KITS_INTERNAL_URL` | `https://ephemeral-protected.api.dev.cdp-int.defra.cloud/fcp-dal-upstream-services-mock/proxy/internal/extapi` |
| `CDP_API_KEY`       | none. Required for the deployed mock, and sent as `x-api-key`                                                  |
| `TEST_USER_EMAIL`   | `testuser01@defra.gov.uk`, sent as the `email` header                                                          |

With the proxy, use a real organisation ID that the test user can view, e.g. `?source=proxy&org=<organisationId>`.
Restart the dev server after changing these settings.

To use an OS Maps API basemap in EPSG:27700 instead of OpenStreetMap reprojected, set `VITE_OS_MAPS_API_KEY`.

## Assumptions to confirm with upstream

- Which coordinate system `/centroids` and `/geometries` use upstream. The mock uses EPSG:27700 throughout.
- That a real parcelId is always the parcel's position in its sheet to 10 m, which the parcel list uses to zoom to a
  parcel. If it isn't, the map zooms to the wrong place, and the parcel is only highlighted once you pan to it.
- `/centroids` takes no `historicDate`, so the zoomed-out view can't show historic data.
- Which centroid upstream's `bbox` filter uses (a true centroid, which can fall outside an odd-shaped parcel, or a
  point on the surface like `/centroids`), and which edges of the box count.
