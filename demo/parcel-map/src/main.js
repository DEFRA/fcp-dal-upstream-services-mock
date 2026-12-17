import 'ol/ol.css'
import './style.css'
import proj4 from 'proj4'
import Feature from 'ol/Feature.js'
import OlMap from 'ol/Map.js'
import Control from 'ol/control/Control.js'
import View from 'ol/View.js'
import { boundingExtent, buffer, getCenter } from 'ol/extent.js'
import GeoJSON from 'ol/format/GeoJSON.js'
import Point from 'ol/geom/Point.js'
import { fromExtent } from 'ol/geom/Polygon.js'
import TileLayer from 'ol/layer/Tile.js'
import VectorLayer from 'ol/layer/Vector.js'
import { tile as tileStrategy } from 'ol/loadingstrategy.js'
import { get as getProjection } from 'ol/proj.js'
import { register } from 'ol/proj/proj4.js'
import Cluster from 'ol/source/Cluster.js'
import OSM from 'ol/source/OSM.js'
import VectorSource from 'ol/source/Vector.js'
import XYZ from 'ol/source/XYZ.js'
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from 'ol/style.js'
import TileGrid from 'ol/tilegrid/TileGrid.js'
import {
  BBOX_TILE_SIZES,
  BNG_EXTENT,
  DEFAULT_BBOX_TILE_SIZE,
  DEFAULT_GROUP_SIZE,
  DEFAULT_TILE_MODE,
  GROUP_SIZES,
  TILE_MODES,
  bboxTileLabel,
  formatMetres,
  formatTileSize,
  groupAt,
  gridSquare,
  isValidBboxTileSize,
  groupTileSize,
  isValidGroupSize
} from '../shared/grid.js'

// ---------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------

const params = new URLSearchParams(location.search)

// Where /centroids and /geometries come from, both via the dev server (see vite.config.js):
//   mock  - the DAL mock running locally (synthetic data)
//   proxy - the DAL mock's KITS proxy (real upstream data); needs a real organisation ID
const SOURCES = {
  mock: { prefix: '/local-mock', label: 'the local DAL mock' },
  proxy: { prefix: '/mock-proxy', label: 'the DAL mock proxy' }
}
const SOURCE = params.get('source') === 'proxy' ? 'proxy' : 'mock'

// Defaults to the mock's large-geometries organisation: 23,000 distinct farm fields.
const ORG_ID = params.get('org') ?? '9300000'
const API = `${SOURCES[SOURCE].prefix}/lms/organisation/${ORG_ID}`

// When zoomed in, parcels load one square tile at a time, requested either:
//   group - by group. Upstream matches a group as a sheetId prefix, so only sizes 2 (SS,
//           100 km) and 6 (SS7607, a 1 km sheet) are squares.
//   bbox  - by the tile's bounding box, so any size that divides 100 km works.
const TILE_MODE = TILE_MODES.includes(params.get('tiles'))
  ? params.get('tiles')
  : DEFAULT_TILE_MODE
const BY_GROUP = TILE_MODE === 'group'

// Where the zoomed-out clusters' points come from:
//   centroids - /centroids, one point inside each parcel
//   parcels   - /parcels/historic/{date}, each parcel's position from its sheetId and
//               parcelId (see parcelLocation)
const CLUSTER_SOURCES = ['centroids', 'parcels']
const CLUSTER_SOURCE = CLUSTER_SOURCES.includes(params.get('clusters'))
  ? params.get('clusters')
  : 'centroids'

const requestedGroupSize = Number(params.get('groupSize'))
const GROUP_SIZE = isValidGroupSize(requestedGroupSize)
  ? requestedGroupSize
  : DEFAULT_GROUP_SIZE

const requestedTileSize = Number(params.get('tileSize'))
const BBOX_TILE_SIZE = isValidBboxTileSize(requestedTileSize)
  ? requestedTileSize
  : DEFAULT_BBOX_TILE_SIZE

// Tiles are TILE_WIDTH x TILE_HEIGHT metres. Bbox tiles are square, but most group sizes
// are strips (see shared/grid.js).
const [TILE_WIDTH, TILE_HEIGHT] = BY_GROUP
  ? groupTileSize(GROUP_SIZE)
  : [BBOX_TILE_SIZE, BBOX_TILE_SIZE]

// Above this resolution (metres per pixel) show clusters; at or below it, show parcels.
// At 20 m/px a 10 km tile is 500px across, so only a handful of tiles are ever in view.
// Narrower tiles switch at a finer resolution (1 km tiles at 5 m/px), so the view isn't
// hundreds of tiles wide.
const DETAIL_MAX_RESOLUTION = Math.min(
  20,
  Math.min(TILE_WIDTH, TILE_HEIGHT) / 200
)

// Show "sheetId parcelId" labels once parcels are big enough to carry them.
const LABEL_MAX_RESOLUTION = 4

// ---------------------------------------------------------------------------------------
// British National Grid projection
// ---------------------------------------------------------------------------------------

proj4.defs(
  'EPSG:27700',
  '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy ' +
    '+towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs'
)
register(proj4)
getProjection('EPSG:27700').setExtent(BNG_EXTENT)

// ---------------------------------------------------------------------------------------
// Requests (with an on-screen log so you can watch tiles load and cache)
// ---------------------------------------------------------------------------------------

const logElement = document.querySelector('#request-log')

const logRequest = ({ path, status, ms }) => {
  const item = document.createElement('li')
  const cells = [
    [path, 'path'],
    [String(status), status >= 400 ? 'error' : ''],
    [`${ms}ms`, '']
  ]
  for (const [text, className] of cells) {
    const span = document.createElement('span')
    span.textContent = text
    span.className = className
    if (className === 'path') span.title = text
    item.append(span)
  }
  logElement.prepend(item)
  while (logElement.children.length > 50) logElement.lastChild.remove()
}

// A failed request, with the HTTP status (none for a network error)
class RequestError extends Error {
  constructor(path, status) {
    super(`${status ?? 'network error'} ${path}`)
    this.status = status
  }
}

const fetchJson = async (path) => {
  const started = performance.now()
  const response = await fetch(`${API}${path}`)
  logRequest({
    path,
    status: response.status,
    ms: Math.round(performance.now() - started)
  })
  if (!response.ok) throw new RequestError(path, response.status)
  return response.json()
}

// ---------------------------------------------------------------------------------------
// Parcels: every parcel in the organisation, for the parcel list and (optionally) clusters
// ---------------------------------------------------------------------------------------

// Today as upstream's historic date, e.g. 16-Dec-26
const historicDate = (date) => {
  const day = String(date.getDate()).padStart(2, '0')
  const month = date.toLocaleString('en-GB', { month: 'short' }).slice(0, 3)
  const year = String(date.getFullYear()).slice(-2)
  return `${day}-${month}-${year}`
}

// Where a parcel is, without loading its geometry. A parcelId is a position within its
// sheet to 10 m (2 easting digits, then 2 northing digits), so this is the middle of that
// 10 m square. Null if the reference isn't in that form.
const parcelLocation = ({ sheetId, parcelId }) => {
  const sheet = gridSquare(sheetId)
  const digits = /^(\d{2})(\d{2})$/.exec(parcelId)
  if (!sheet || sheet.metres !== 1000 || !digits) return null
  return [
    sheet.easting + Number(digits[1]) * 10 + 5,
    sheet.northing + Number(digits[2]) * 10 + 5
  ]
}

const parcelsRequest = fetchJson(
  `/parcels/historic/${historicDate(new Date())}`
)

// ---------------------------------------------------------------------------------------
// Zoomed out: clusters
// ---------------------------------------------------------------------------------------

// One point per parcel, from /centroids or /parcels (see CLUSTER_SOURCE), clustered in the
// browser so counts follow the zoom.
//
// With minDistance equal to distance, OpenLayers places each cluster on the parcel that
// started it (rather than the average of its members), and those starting parcels are always
// at least CLUSTER_DISTANCE pixels apart. So clusters never overlap as long as every circle,
// outline included, is at most CLUSTER_DISTANCE / 2 in radius.
const CLUSTER_DISTANCE = 60
const CLUSTER_STROKE_WIDTH = 2
const MAX_CLUSTER_RADIUS = CLUSTER_DISTANCE / 2 - CLUSTER_STROKE_WIDTH / 2 - 1 // 1px gap

const clusterPointSource = new VectorSource()
const clusterSource = new Cluster({
  source: clusterPointSource,
  distance: CLUSTER_DISTANCE,
  minDistance: CLUSTER_DISTANCE
})
const clusterDetailsElement = document.querySelector('#cluster-details')
const clusterPoints =
  CLUSTER_SOURCE === 'parcels'
    ? parcelsRequest.then((parcels) => {
        const points = parcels.map(parcelLocation).filter(Boolean)
        const skipped = parcels.length - points.length
        clusterDetailsElement.textContent = skipped
          ? `${skipped.toLocaleString('en-GB')} of ${parcels.length.toLocaleString('en-GB')} parcels have no sheetId and parcelId to place them by, so aren't clustered.`
          : 'Each point is the 10 m square its parcelId names in its sheet.'
        return points
      })
    : fetchJson('/centroids').then((centroids) =>
        centroids.map(({ x, y }) => [x, y])
      )
clusterPoints
  .then((points) =>
    clusterPointSource.addFeatures(
      points.map((point) => new Feature(new Point(point)))
    )
  )
  .catch((error) => {
    console.error(`Failed to load cluster points from ${CLUSTER_SOURCE}`, error)
    clusterDetailsElement.textContent = `Couldn't load clusters (${error.message})`
  })

const clusterStyles = new Map()
const clusterStyle = (feature) => {
  const count = feature.get('features').length
  if (!clusterStyles.has(count)) {
    // Grows with the log of the count, from 12px for 2 parcels up to MAX_CLUSTER_RADIUS
    const radius =
      count === 1
        ? 6
        : Math.min(MAX_CLUSTER_RADIUS, 10 + Math.log2(count) * 1.6)
    clusterStyles.set(
      count,
      new Style({
        image: new CircleStyle({
          radius,
          fill: new Fill({ color: 'rgba(0, 112, 60, 0.85)' }),
          stroke: new Stroke({ color: '#fff', width: CLUSTER_STROKE_WIDTH })
        }),
        text:
          count === 1
            ? undefined
            : new Text({
                text: String(count),
                font: 'bold 12px system-ui, sans-serif',
                fill: new Fill({ color: '#fff' })
              })
      })
    )
  }
  return clusterStyles.get(count)
}

const clusterLayer = new VectorLayer({
  source: clusterSource,
  style: clusterStyle,
  minResolution: DETAIL_MAX_RESOLUTION
})

// ---------------------------------------------------------------------------------------
// Zoomed in: parcel geometries, loaded one national grid tile at a time
// ---------------------------------------------------------------------------------------

// One fixed zoom level whose tiles are exactly TILE_WIDTH x TILE_HEIGHT, and line up with
// the national grid because the origin is the grid's false origin (0, 0).
const TILE_PIXELS = 256
const tileGrid = new TileGrid({
  extent: BNG_EXTENT,
  origin: [0, 0],
  resolutions: [TILE_WIDTH / TILE_PIXELS],
  tileSize: [TILE_PIXELS, (TILE_PIXELS * TILE_HEIGHT) / TILE_WIDTH]
})
const tilesForExtent = tileStrategy(tileGrid)

// The tile containing a point, as "column,row"
const tileKey = (x, y) =>
  `${Math.floor(x / TILE_WIDTH)},${Math.floor(y / TILE_HEIGHT)}`

// Which tiles have parcels, so empty ones aren't requested. This needs the 1 km sheets the
// organisation has parcels in, from:
//   centroids - /centroids/groups?groupSize=6, one feature per sheet
//   parcels   - the sheetIds in /parcels, which is already loaded, so no extra request
// Each parcel is in the tile its sheet is in: by group, because the group is a sheetId
// prefix, and by bbox, because a parcel's centroid is in its sheet. Tiles are at least 1 km
// each way, except 500 m bbox tiles, where all four tiles in a sheet with parcels are
// requested. If the request fails, every tile is requested.
const occupiedSheets =
  CLUSTER_SOURCE === 'parcels'
    ? parcelsRequest.then((parcels) => parcels.map(({ sheetId }) => sheetId))
    : fetchJson('/centroids/groups?groupSize=6').then(({ features }) =>
        // Upstream returns a null feature for some requests, so skip anything unexpected
        features.map((feature) => feature?.groupId)
      )
const occupiedTiles = occupiedSheets
  .then((sheetIds) => {
    const tiles = new Set()
    for (const sheetId of new Set(sheetIds)) {
      const square = sheetId && gridSquare(sheetId)
      if (!square) continue
      const { easting, northing, metres } = square
      const stepX = Math.min(metres, TILE_WIDTH)
      const stepY = Math.min(metres, TILE_HEIGHT)
      for (let x = easting; x < easting + metres; x += stepX) {
        for (let y = northing; y < northing + metres; y += stepY) {
          tiles.add(tileKey(x + stepX / 2, y + stepY / 2))
        }
      }
    }
    return tiles
  })
  .catch((error) => {
    console.error(
      `Failed to load occupied sheets from ${CLUSTER_SOURCE}: requesting every tile`,
      error
    )
    return null
  })

// What to call a tile, and the request for its parcels
const tileRequest = (extent) => {
  if (BY_GROUP) {
    const group = groupAt(...getCenter(extent), GROUP_SIZE)
    return {
      tile: group,
      path: `/geometries?bbox=0,0,0,0&group=${encodeURIComponent(group)}`
    }
  }
  // Round to the metre, as tile edges are whole metres
  const [minX, minY, maxX, maxY] = extent.map(Math.round)
  return {
    tile: bboxTileLabel(minX, minY, BBOX_TILE_SIZE),
    path: `/geometries?bbox=${minX},${minY},${maxX},${maxY}`
  }
}

// Loading indicator, shown at the top right of the map while any tile's parcels are being
// requested (added to the map as a control below).
const loadingTiles = new Set()
const loadingElement = document.createElement('div')
loadingElement.className = 'tile-loading ol-unselectable'
loadingElement.setAttribute('role', 'status')
loadingElement.hidden = true
const updateLoading = () => {
  const count = loadingTiles.size
  loadingElement.hidden = count === 0
  loadingElement.textContent = `Loading ${count} ${count === 1 ? 'tile' : 'tiles'}…`
}

// Debug layer: outline each tile with its name and what happened to it.
const tileOutlineSource = new VectorSource()
const markTile = (extent, tile, status) => {
  let feature = tileOutlineSource.getFeatureById(tile)
  if (!feature) {
    feature = new Feature(fromExtent(extent))
    feature.setId(tile)
    tileOutlineSource.addFeature(feature)
  }
  feature.setProperties({ tile, status })
}

const format = new GeoJSON()
// Failed attempts so far for each tile, to space out retries
const retries = new Map()
const parcelSource = new VectorSource({
  // A parcel belongs to one tile, the one its sheet (by group) or its centroid (by bbox) is
  // in, but can spill over the edge, so also load tiles within 1 km of the view.
  strategy: (extent, resolution) =>
    tilesForExtent(buffer(extent, 1000), resolution),
  // Only tiles with parcels are requested (see occupiedTiles). Empty tiles are marked as
  // loaded without a request.
  loader: async (extent, _resolution, _projection, success, failure) => {
    const { tile, path } = tileRequest(extent)
    const tiles = await occupiedTiles
    if (tiles && !tiles.has(tileKey(...getCenter(extent)))) {
      markTile(extent, tile, 'no parcels\n(not requested)')
      success([])
      return
    }
    markTile(extent, tile, 'loading…')
    loadingTiles.add(tile)
    updateLoading()
    fetchJson(path)
      .then(({ features }) => {
        // Upstream's CapdFeatureCollection omits "type", which the GeoJSON reader needs
        const loaded = format.readFeatures({
          type: 'FeatureCollection',
          features
        })
        for (const feature of loaded) feature.set('tile', tile)
        // Features whose ID is already in the source are ignored, so parcels aren't duplicated
        parcelSource.addFeatures(loaded)
        markTile(
          extent,
          tile,
          loaded.length ? `${loaded.length} parcels` : 'no parcels'
        )
        retries.delete(tile)
        success(loaded)
      })
      .catch((error) => {
        console.error(`Failed to load tile ${tile}`, error)
        const { status } = error
        // The tile stays marked as loaded, so OpenLayers doesn't request it again on the
        // next render (which would retry it straight away, over and over).
        failure()
        // A client error such as 403 or 404 will fail the same way every time: don't retry.
        if (status >= 400 && status < 500) {
          markTile(extent, tile, `error ${status}`)
          return
        }
        // Otherwise (5xx or a network error) retry later, waiting longer after each failure.
        const attempt = (retries.get(tile) ?? 0) + 1
        retries.set(tile, attempt)
        const delay = Math.min(60_000, 2_000 * 2 ** (attempt - 1))
        const reason = status ? `error ${status}` : 'network error'
        markTile(extent, tile, `${reason}\nretry in ${delay / 1000}s`)
        setTimeout(() => {
          parcelSource.removeLoadedExtent(extent)
          parcelSource.changed()
        }, delay)
      })
      .finally(() => {
        loadingTiles.delete(tile)
        updateLoading()
      })
  }
})

// The selected parcel's ID, as a string. Kept by ID rather than as a feature, so a parcel
// picked from the list can be selected before its tile has loaded.
let selectedParcelId = null

const parcelStroke = new Stroke({ color: '#00703c', width: 1.5 })
const parcelFill = new Fill({ color: 'rgba(0, 112, 60, 0.2)' })
const selectedStroke = new Stroke({ color: '#ffdd00', width: 3 })
const selectedFill = new Fill({ color: 'rgba(255, 221, 0, 0.35)' })

const parcelStyle = (feature, resolution) => {
  const selected = String(feature.getId()) === selectedParcelId
  return new Style({
    stroke: selected ? selectedStroke : parcelStroke,
    fill: selected ? selectedFill : parcelFill,
    text:
      resolution <= LABEL_MAX_RESOLUTION
        ? new Text({
            text: `${feature.get('sheetId')} ${feature.get('parcelId')}`,
            font: '12px system-ui, sans-serif',
            fill: new Fill({ color: '#0b0c0c' }),
            stroke: new Stroke({ color: '#fff', width: 3 }),
            overflow: false
          })
        : undefined
  })
}

const parcelLayer = new VectorLayer({
  source: parcelSource,
  style: parcelStyle,
  maxResolution: DETAIL_MAX_RESOLUTION
})

// Shown at every zoom level, so the tiles loaded so far stay visible when zoomed out to
// clusters. (Tiles only load when zoomed in, as that's when parcels are shown.)
// Each tile's label is hidden when the tile is too narrow on screen to hold it.
const TILE_LABEL_MIN_PIXELS = 100
const tileOutlineLayer = new VectorLayer({
  source: tileOutlineSource,
  style: (feature, resolution) =>
    new Style({
      // Requested tiles are outlined in red. Failed tiles are red too, so they get a
      // thicker, solid line to stand out.
      stroke: feature.get('status').includes('error')
        ? new Stroke({ color: '#d4351c', width: 3 })
        : new Stroke({
            color: feature.get('status').startsWith('no parcels')
              ? 'rgba(80, 90, 95, 0.3)'
              : '#d4351c',
            width: 1,
            lineDash: [6, 4]
          }),
      text:
        Math.min(TILE_WIDTH, TILE_HEIGHT) / resolution >= TILE_LABEL_MIN_PIXELS
          ? new Text({
              text: `${feature.get('tile')}\n${feature.get('status')}`,
              font: '12px ui-monospace, monospace',
              fill: new Fill({ color: '#1d70b8' }),
              stroke: new Stroke({ color: '#fff', width: 3 })
            })
          : undefined
    })
})

// ---------------------------------------------------------------------------------------
// Basemap: OS Maps API in EPSG:27700 if a key is provided, otherwise OSM reprojected
// ---------------------------------------------------------------------------------------

const osMapsApiKey = import.meta.env.VITE_OS_MAPS_API_KEY
const basemapSource = osMapsApiKey
  ? new XYZ({
      url: `https://api.os.uk/maps/raster/v1/zxy/Light_27700/{z}/{x}/{y}.png?key=${osMapsApiKey}`,
      projection: 'EPSG:27700',
      tileGrid: new TileGrid({
        resolutions: [896, 448, 224, 112, 56, 28, 14, 7, 3.5, 1.75],
        origin: [-238375, 1376256]
      }),
      attributions: 'Contains OS data © Crown copyright and database rights'
    })
  : new OSM()

// ---------------------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------------------

const view = new View({
  projection: 'EPSG:27700',
  center: [420_000, 300_000],
  resolution: 1200,
  minResolution: 0.25,
  maxResolution: 3000,
  extent: BNG_EXTENT,
  constrainOnlyCenter: true
})

const map = new OlMap({
  target: 'map',
  layers: [
    new TileLayer({ source: basemapSource }),
    clusterLayer,
    parcelLayer,
    tileOutlineLayer
  ],
  view
})
map.addControl(new Control({ element: loadingElement }))

// ---------------------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------------------

const zoomToDetail = (center) =>
  view.animate({
    center,
    resolution: DETAIL_MAX_RESOLUTION * 0.6,
    duration: 500
  })

const showSelected = (feature) => {
  const list = document.querySelector('#selected')
  list.replaceChildren()
  if (!feature) {
    list.innerHTML = '<dd>Zoom in and click a parcel</dd>'
    return
  }
  const rows = [
    ['ID', feature.getId()],
    ['Sheet', feature.get('sheetId')],
    ['Parcel', feature.get('parcelId')],
    ['Area', `${Number(feature.get('area')).toFixed(2)} ha`],
    ['Tile', feature.get('tile')]
  ]
  for (const [term, value] of rows) {
    const dt = document.createElement('dt')
    dt.textContent = term
    const dd = document.createElement('dd')
    dd.textContent = value
    list.append(dt, dd)
  }
}

const selectParcel = (id) => {
  selectedParcelId = id
  parcelLayer.changed()
  showSelected(id === null ? null : parcelSource.getFeatureById(id))
  renderParcelList()
}

// A parcel picked from the list is selected straight away, but its tile may not have
// loaded yet: fill in its details once it does.
parcelSource.on('addfeature', ({ feature }) => {
  if (String(feature.getId()) === selectedParcelId) showSelected(feature)
})

map.on('singleclick', (event) => {
  const showingClusters = view.getResolution() >= DETAIL_MAX_RESOLUTION

  if (showingClusters) {
    const cluster = map.forEachFeatureAtPixel(
      event.pixel,
      (feature) => feature,
      {
        layerFilter: (layer) => layer === clusterLayer
      }
    )
    if (!cluster) return
    const members = cluster.get('features')
    if (members.length > 1) {
      const extent = boundingExtent(
        members.map((member) => member.getGeometry().getCoordinates())
      )
      view.fit(buffer(extent, 500), {
        duration: 500,
        padding: [60, 60, 60, 60],
        minResolution: 2
      })
    } else {
      zoomToDetail(cluster.getGeometry().getCoordinates())
    }
    return
  }

  const feature = map.forEachFeatureAtPixel(event.pixel, (feature) => feature, {
    layerFilter: (layer) => layer === parcelLayer
  })
  selectParcel(feature ? String(feature.getId()) : null)
  scrollParcelIntoView(selectedParcelId)
})

map.on('pointermove', (event) => {
  if (event.dragging) return
  const hit = map.hasFeatureAtPixel(event.pixel, {
    layerFilter: (layer) => layer === clusterLayer || layer === parcelLayer
  })
  map.getTargetElement().style.cursor = hit ? 'pointer' : ''
})

const modeElement = document.querySelector('#mode')
const updateMode = () => {
  const resolution = view.getResolution()
  const metres = Math.round(resolution * 10) / 10
  modeElement.textContent =
    resolution >= DETAIL_MAX_RESOLUTION
      ? `Clusters · ${metres} m/px (parcels appear below ${DETAIL_MAX_RESOLUTION} m/px)`
      : BY_GROUP
        ? `Parcels by ${formatTileSize([TILE_WIDTH, TILE_HEIGHT])} group tile (groupSize ${GROUP_SIZE}) · ${metres} m/px`
        : `Parcels by ${formatMetres(BBOX_TILE_SIZE)} bbox tile · ${metres} m/px`
}
view.on('change:resolution', updateMode)
updateMode()

document.querySelector('#show-tiles').addEventListener('change', (event) => {
  tileOutlineLayer.setVisible(event.target.checked)
})

// Changing how tiles are requested, or their size, changes the tile grid, so reload with
// the new settings in the URL. The size options depend on the mode.
const GROUP_EXAMPLE = 'SS7607'
const tileModeSelect = document.querySelector('#tile-mode')
const tileSizeSelect = document.querySelector('#tile-size')
document.querySelector('#tile-size-label').textContent = BY_GROUP
  ? 'Characters in the group (a sheetId prefix)'
  : 'Tile size (a national grid square)'

const sizeOptions = BY_GROUP
  ? [...GROUP_SIZES]
      .reverse()
      .map((size) => [
        size,
        `${size}: ${formatTileSize(groupTileSize(size))} (e.g. ${GROUP_EXAMPLE.slice(0, size)})`
      ])
  : BBOX_TILE_SIZES.map((metres) => [metres, formatMetres(metres)])
tileSizeSelect.replaceChildren(
  ...sizeOptions.map(([value, label]) => new Option(label, String(value)))
)
tileSizeSelect.value = String(BY_GROUP ? GROUP_SIZE : BBOX_TILE_SIZE)
tileModeSelect.value = TILE_MODE

tileModeSelect.addEventListener('change', () => {
  params.set('tiles', tileModeSelect.value)
  location.search = params.toString()
})
tileSizeSelect.addEventListener('change', () => {
  params.set(BY_GROUP ? 'groupSize' : 'tileSize', tileSizeSelect.value)
  location.search = params.toString()
})

// Changing where clusters come from reloads, like the other settings
const clusterSourceSelect = document.querySelector('#cluster-source')
clusterSourceSelect.value = CLUSTER_SOURCE
clusterSourceSelect.addEventListener('change', () => {
  params.set('clusters', clusterSourceSelect.value)
  location.search = params.toString()
})

// Changing the data source discards everything loaded, so reload with it in the URL.
const sourceSelect = document.querySelector('#source')
sourceSelect.value = SOURCE
sourceSelect.addEventListener('change', () => {
  params.set('source', sourceSelect.value)
  location.search = params.toString()
})

document.querySelector('#source-details').textContent =
  `Organisation ${ORG_ID} from ${SOURCES[SOURCE].label}. Add ?org=… to the URL to change it.`

// ---------------------------------------------------------------------------------------
// Parcel list: every parcel in the organisation, from /parcels/historic/{date}
// ---------------------------------------------------------------------------------------

const PARCEL_ROW_HEIGHT = 28 // matches .parcel-list li in style.css
const PARCEL_ROW_OVERSCAN = 10 // rows rendered above and below the visible ones
const parcelListElement = document.querySelector('#parcel-list')
const parcelRowsElement = document.querySelector('#parcel-rows')
const parcelCountElement = document.querySelector('#parcel-count')
const parcelFilterInput = document.querySelector('#parcel-filter')

let allParcels = []
let shownParcels = []

// Large organisations have tens of thousands of parcels, so only the rows in view are in
// the DOM. The list is given its full height, and the rows are positioned within it.
function renderParcelList() {
  parcelRowsElement.style.height = `${shownParcels.length * PARCEL_ROW_HEIGHT}px`
  const { scrollTop, clientHeight } = parcelListElement
  const first = Math.max(
    0,
    Math.floor(scrollTop / PARCEL_ROW_HEIGHT) - PARCEL_ROW_OVERSCAN
  )
  const last = Math.min(
    shownParcels.length,
    Math.ceil((scrollTop + clientHeight) / PARCEL_ROW_HEIGHT) +
      PARCEL_ROW_OVERSCAN
  )
  const rows = []
  for (let index = first; index < last; index++) {
    const parcel = shownParcels[index]
    const item = document.createElement('li')
    item.style.top = `${index * PARCEL_ROW_HEIGHT}px`
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.id = parcel.id
    button.disabled = !parcel.location
    button.title = parcel.location
      ? `Show ${parcel.label} on the map`
      : `${parcel.label} has no grid reference to locate it by`
    if (parcel.id === selectedParcelId)
      button.setAttribute('aria-current', 'true')
    const label = document.createElement('span')
    label.textContent = parcel.label
    const area = document.createElement('span')
    area.className = 'area'
    area.textContent = parcel.area
    button.append(label, area)
    item.append(button)
    rows.push(item)
  }
  parcelRowsElement.replaceChildren(...rows)
}

const scrollParcelIntoView = (id) => {
  const index = shownParcels.findIndex((parcel) => parcel.id === id)
  if (index === -1) return
  const top = index * PARCEL_ROW_HEIGHT
  const { scrollTop, clientHeight } = parcelListElement
  if (top < scrollTop || top + PARCEL_ROW_HEIGHT > scrollTop + clientHeight) {
    parcelListElement.scrollTop = top - clientHeight / 2 + PARCEL_ROW_HEIGHT / 2
  }
}

const updateParcelCount = () => {
  const total = allParcels.length.toLocaleString('en-GB')
  parcelCountElement.textContent =
    shownParcels.length === allParcels.length
      ? `${total} parcels`
      : `${shownParcels.length.toLocaleString('en-GB')} of ${total} parcels`
}

// Matches the sheet and parcel ID together, ignoring spaces and case, so "ss7607 9466",
// "SS76079466" and "SS76" all work.
const applyParcelFilter = () => {
  const query = parcelFilterInput.value.replaceAll(/\s/g, '').toUpperCase()
  shownParcels = query
    ? allParcels.filter((parcel) => parcel.key.includes(query))
    : allParcels
  parcelListElement.scrollTop = 0
  updateParcelCount()
  renderParcelList()
}

parcelFilterInput.addEventListener('input', applyParcelFilter)
parcelListElement.addEventListener('scroll', renderParcelList)
new ResizeObserver(renderParcelList).observe(parcelListElement)

parcelRowsElement.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-id]')
  if (!button) return
  const parcel = allParcels.find(({ id }) => id === button.dataset.id)
  if (!parcel?.location) return
  selectParcel(parcel.id)
  // Zoom in far enough to show parcels (and their labels), so its tile loads
  view.animate({
    center: parcel.location,
    resolution: Math.min(view.getResolution(), LABEL_MAX_RESOLUTION / 2),
    duration: 500
  })
})

// Once the parcels have loaded, fit the map to them all, unless you've already moved it.
// Each parcel's position is from its sheetId and parcelId (see parcelLocation), which is a
// point in the parcel rather than its edges, so add a margin for the parcels' extent.
const PARCELS_FIT_MARGIN = 500 // metres
const PARCELS_FIT_MIN_RESOLUTION = 2 // metres per pixel, so one small farm isn't too close
const initialCenter = view.getCenter()
const initialResolution = view.getResolution()
const fitToParcels = (parcels) => {
  const points = parcels.map(({ location }) => location).filter(Boolean)
  if (!points.length) return
  const [x, y] = view.getCenter()
  const moved =
    x !== initialCenter[0] ||
    y !== initialCenter[1] ||
    view.getResolution() !== initialResolution
  if (moved) return
  view.fit(buffer(boundingExtent(points), PARCELS_FIT_MARGIN), {
    padding: [40, 40, 40, 40],
    minResolution: PARCELS_FIT_MIN_RESOLUTION,
    duration: 500
  })
}

parcelsRequest
  .then((parcels) => {
    allParcels = parcels
      .map((parcel) => ({
        id: String(parcel.id),
        label: `${parcel.sheetId} ${parcel.parcelId}`,
        key: `${parcel.sheetId}${parcel.parcelId}`.toUpperCase(),
        area: `${Number(parcel.area).toFixed(2)} ha`,
        location: parcelLocation(parcel)
      }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    applyParcelFilter()
    fitToParcels(allParcels)
  })
  .catch((error) => {
    console.error('Failed to load parcels', error)
    parcelCountElement.textContent = `Couldn't load parcels (${error.message})`
  })
