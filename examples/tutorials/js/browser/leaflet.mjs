// Leaflet (docs/tutorials/interactive-maps.md): a label layer re-solved after every pan and
// zoom, warm-started from the previous result. Checked by ../browser-checks.mjs.
// --8<-- [start:leaflet]
import { labelLayer } from "@label-anything/extras/leaflet";

// L: the Leaflet namespace (import L from "leaflet"), map: an L.Map
export function addCityLabels(L, map, cities) {
  return labelLayer(L, cities, {
    latLng: (d) => [d.lat, d.lon],
    text: (d) => d.name,
    id: (d) => d.id,                           // stable ids: labels keep their places
    priority: (d) => d.population,             // the same priority on every zoom level: labels nest
    mark: { shape: "icon", w: 25, h: 41 },     // Leaflet's default marker pin (tip on the point)
    font: { family: "sans-serif", size: 12 },
  }).addTo(map);
}
// --8<-- [end:leaflet]

// --8<-- [start:streets]
// streets: [{ id, name, latLngs: [[lat, lon], ...], width }], places: [{ id, name, lat, lon }]
export function addStreetLabels(L, map, streets, places) {
  return labelLayer(L, [...streets, ...places], {
    line: (d) => d.latLngs,                    // the whole street: it is named on the piece in view
    latLng: (d) => [d.lat, d.lon],             // of the data without a line
    text: (d) => d.name,
    id: (d) => d.id,
    strokeWidth: (d) => d.width,               // as drawn, in px: a wide street carries its name
    font: { family: "sans-serif", size: 11 },
    halo: "white",
  }).addTo(map);
}
// --8<-- [end:streets]
