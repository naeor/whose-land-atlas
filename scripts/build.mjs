// Whose Land? — data build (no dependencies; Node 18+).
//
// Reads the delivered data package in ../data, projects every coordinate with the
// exact transform recorded in projection.json, checks the result against the
// printed SVG drawings, and writes ../docs/atlas.json for the website.
//
// Historical geometry is never edited here: only projected and rounded to 0.01 pt.

import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = (f) => join(root, "data", f);
const out = (f) => join(root, "docs", f);
const readJSON = (f) => JSON.parse(readFileSync(data(f), "utf8"));

// ---------------------------------------------------------------- integrity
const manifest = readJSON("manifest.json");
for (const [file, sha] of Object.entries(manifest)) {
  const got = createHash("sha256").update(readFileSync(data(file))).digest("hex");
  if (got !== sha) throw new Error(`manifest mismatch: ${file}`);
}

// ---------------------------------------------------------------- projection
const P = readJSON("projection.json");
const [LON0, LAT0] = P.extent_lonlat;
const S = P.scale_points_per_degree;
const COS = P.cos_standard_parallel;
const MX = P.map_x_origin_points;
const MY = P.map_y_origin_points;
const PAGE_H = P.page_points[1];
const project = ([lon, lat]) => [MX + (lon - LON0) * COS * S, PAGE_H - (MY + (lat - LAT0) * S)];
const r2 = (n) => Math.round(n * 100) / 100;
const pt = (c) => project(c).map(r2);
const ringPath = (ring, close) =>
  ring.map((c, i) => `${i ? "L" : "M"}${pt(c).join(" ")}`).join("") + (close ? "Z" : "");

const [fx, fyBottom, fx2, fyTop] = P.frame_points_pdf_bottom_left;
const frame = { x: fx, y: PAGE_H - fyTop, w: fx2 - fx, h: fyTop - fyBottom };

// ---------------------------------------------------------------- basemap (G1)
const base = readJSON("geographic_basemap.geojson");
const lakes = [];
const rivers = [];
for (const f of base.features) {
  const g = f.geometry;
  if (f.properties.kind === "modern_lake") {
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    lakes.push({ name: f.properties.name, d: polys.map((p) => p.map((r) => ringPath(r, true)).join("")).join("") });
  } else {
    const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
    rivers.push({ name: f.properties.name, d: lines.map((l) => ringPath(l, false)).join("") });
  }
}

// Labels of the shared ground, at the positions used on the printed base sheet.
// Pittsburgh appears on that sheet as a modern orientation point only.
const label = (text, lon, lat, kind, extra = {}) => {
  const [x, y] = pt([lon, lat]);
  return { text, x, y, kind, ...extra };
};
const baseLabels = [
  label("Lake Superior", -87.9, 47.3, "lake"),
  label("Lake Michigan", -86.85, 44.15, "lake", { rotate: -78 }),
  label("Lake Huron", -81.95, 44.75, "lake"),
  label("Lake Erie", -80.95, 42.1, "lake", { rotate: -24 }),
  label("Lake Ontario", -77.45, 43.6, "lake", { rotate: -8 }),
  label("Mississippi R.", -91.55, 41.95, "river", { rotate: -76 }),
  label("Ohio R.", -83.05, 38.32, "river", { rotate: 8 }),
  label("Wabash R.", -86.5, 39.95, "river", { rotate: -32 }),
];
const refPlaces = [{ name: "Pittsburgh", lon: -80.0, lat: 40.44, note: "Modern orientation point on the printed base sheet; not part of any historical layer." }];

// ---------------------------------------------------------------- history
const hist = readJSON("historical_layers.geojson");
const layersMeta = readJSON("layers.json");
const combos = readJSON("combinations.json");
const sources = readJSON("sources.json");
const notesMd = readFileSync(data("Research_Notes.md"), "utf8");

// Minimal, closed-vocabulary markdown → HTML for our own research text.
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const md = (s) =>
  esc(s.trim())
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(“])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|\s)(https?:\/\/[^\s<]+[^\s<.,;)])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');

// Card rows of the research table.
const method = {};
for (const line of notesMd.split("\n")) {
  const m = line.match(/^\|\s*([A-F])\s*\|(.*)\|(.*)\|\s*$/);
  if (m) method[m[1]] = { evidence: md(m[2]), decision: md(m[3]) };
}
const section = (title) => {
  const i = notesMd.indexOf(title);
  const rest = notesMd.slice(i + title.length);
  const j = rest.search(/\n## /);
  return (j < 0 ? rest : rest.slice(0, j)).trim();
};
const u1Section = section("## UCSB-accessed primary source");
const limitsSection = section("## Interpretation and limits");
const g1Para = notesMd.split("\n").find((l) => l.startsWith("**G1."));
const paras = (s) => s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map(md);

const layers = layersMeta.map((L) => {
  const feats = hist.features.filter((f) => f.properties.layer_id === L.id);
  const props = feats[0].properties;
  const regions = [];
  const boundaries = [];
  const sites = [];
  for (const f of feats) {
    const p = f.properties;
    const g = f.geometry;
    if (p.paper_structure) throw new Error("paper structure in web data");
    if (p.feature_kind === "historical_region") {
      regions.push({ part: p.region_part, d: g.coordinates.map((r) => ringPath(r, true)).join(""), rings: g.coordinates.map((r) => r.map(pt)) });
    } else if (p.feature_kind === "documented_or_schematic_boundary") {
      boundaries.push({ d: ringPath(g.coordinates, false), pts: g.coordinates.map(pt) });
    } else if (p.feature_kind === "documented_place") {
      const [x, y] = pt(g.coordinates);
      sites.push({ name: p.name, x, y, lonlat: g.coordinates, article: p.treaty_article || null, role: p.record_role || null });
    }
  }
  // GeoJSON properties and layers.json must agree; the site shows one text.
  for (const [a, b] of [["title", "title"], ["subtitle", "subtitle"], ["historical_meaning", "historical_meaning"]]) {
    if (props[a] !== L[b]) throw new Error(`text mismatch ${L.id}.${a}`);
  }
  if (props.uncertainty !== L.interpretive_limit) throw new Error(`limit mismatch ${L.id}`);
  return {
    id: L.id,
    year: L.year,
    title: L.title,
    subtitle: L.subtitle,
    meaning: L.historical_meaning,
    limit: L.interpretive_limit,
    evidence: L.evidence_ids,
    style: L.monochrome_style,
    method: method[L.id],
    regions,
    boundaries,
    sites,
  };
});

// Titles and notices of the six stacks as printed on the atlas cover (PDF p. 1).
const printed = {
  "A+B": ["From restriction to a larger claim", "The 1783 border extends well beyond the 1763 colonial restriction."],
  "B+C": ["A border versus a paper plan", "Congress drew possible states within land Britain had relinquished."],
  "B+D": ["Two different agreements", "Greenville addressed Indigenous claims inside the earlier U.S. claim."],
  "D+E": ["Line plus named places", "The treaty listed separate sites beyond its general line."],
  "F+E": ["A post and a conversation", "Diplomacy at Mackinac continued after the 1795 treaty."],
  "C+D+F": ["Plans, treaty, diplomacy", "A proposed grid, negotiated line, and meeting occupy one region."],
};
const combinations = combos.map((c) => {
  const key = c.stack.join("+");
  if (!printed[key]) throw new Error(`no printed title for ${key}`);
  return { key, stack: c.stack, title: printed[key][0], notice: printed[key][1], question: c.question, observation: c.observation, interpretation: c.interpretation, sources: c.source_ids };
});

// Which layers each source supports.
const usedBy = {};
for (const L of layers) for (const s of L.evidence) (usedBy[s] ||= []).push(L.id);
usedBy.G1 = ["base"];
const sourceList = Object.entries(sources).map(([id, s]) => ({ id, ...s, layers: usedBy[id] || [] }));

const atlas = {
  title: "Whose Land?",
  subtitle: "Layers of Power in Early North America",
  scope: "Great Lakes and Ohio Country · 1763–1796",
  url: "https://hist17a.libevra.com/",
  page: { w: P.page_points[0], h: PAGE_H },
  frame,
  extentBox: { x: r2(MX), y: r2(PAGE_H - (MY + (P.extent_lonlat[3] - LAT0) * S)), x2: r2(MX + (P.extent_lonlat[2] - LON0) * COS * S), y2: r2(PAGE_H - MY) },
  projection: { text: P.print_projection, extent: P.extent_lonlat, lon0: LON0, lat0: LAT0, s: S, cos: COS, mx: MX, my: MY, pageH: PAGE_H },
  graticule: { lons: [-90, -85, -80, -75], lats: [40, 45] },
  basemap: { lakes, rivers, labels: baseLabels, places: refPlaces.map((r) => ({ ...r, ...Object.fromEntries(["x", "y"].map((k, i) => [k, pt([r.lon, r.lat])[i]])) })) },
  layers,
  combinations,
  sources: sourceList,
  // The second limits paragraph also records print production (cut masks, hand cutting);
  // the web edition keeps its first sentence, which states the shared projection and frame.
  notes: { u1: paras(u1Section), limits: paras(limitsSection).map((p, i) => (i === 0 ? p : p.split(/(?<=\.)\s+/)[0])), g1: g1Para ? md(g1Para) : "" },
  readme: readFileSync(data("README.md"), "utf8"),
};

mkdirSync(out("data"), { recursive: true });
mkdirSync(out("print"), { recursive: true });
writeFileSync(out("atlas.json"), JSON.stringify(atlas));
// Copy published files only when they differ (a file held open by a viewer cannot be overwritten on Windows).
const same = (a, b) => { try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; } };
for (const [src, dst] of [["historical_layers.geojson", "data/historical_layers.geojson"], ["geographic_basemap.geojson", "data/geographic_basemap.geojson"], ["Whose_Land_Print_Atlas.pdf", "print/Whose_Land_Print_Atlas.pdf"]]) {
  if (!same(data(src), out(dst))) copyFileSync(data(src), out(dst));
}

// ---------------------------------------------------------------- alignment check
// Every coordinate pair in historical_X.svg must be reproduced by our projection.
let worst = 0;
for (const L of layers) {
  const svg = readFileSync(data(`historical_${L.id}.svg`), "utf8");
  const svgPts = [];
  for (const m of svg.matchAll(/d="([^"]+)"/g)) {
    if (m[1].startsWith("M 0 ") || m[1].startsWith("M 4 0")) continue; // pattern tiles
    for (const p of m[1].matchAll(/(-?\d+\.?\d*) (-?\d+\.?\d*)/g)) svgPts.push([+p[1], +p[2]]);
  }
  for (const m of svg.matchAll(/cx="([\d.]+)" cy="([\d.]+)"/g)) svgPts.push([+m[1], +m[2]]);
  const ours = [...L.regions.flatMap((r) => r.rings.flat()), ...L.boundaries.flatMap((b) => b.pts), ...L.sites.map((s) => [s.x, s.y])];
  for (const [x, y] of svgPts) {
    let best = Infinity;
    for (const [a, b] of ours) best = Math.min(best, Math.hypot(a - x, b - y));
    worst = Math.max(worst, best);
  }
  console.log(`layer ${L.id}: ${svgPts.length} printed vertices matched`);
}
console.log(`max deviation from printed SVG: ${worst.toFixed(3)} pt`);
if (worst > 0.02) throw new Error("projection does not reproduce the printed drawings");
// Cache-busting: stamp asset URLs in index.html with a content hash.
const stamp = createHash("sha256").update(["app.js", "styles.css", "atlas.json"].map((f) => readFileSync(out(f))).join("")).digest("hex").slice(0, 10);
const html = readFileSync(out("index.html"), "utf8").replace(/(styles\.css|app\.js)(\?v=[\w]+)?"/g, `$1?v=${stamp}"`);
writeFileSync(out("index.html"), html);
console.log(`asset stamp ${stamp}`);
const size = readFileSync(out("atlas.json")).length;
console.log(`atlas.json ${(size / 1024).toFixed(1)} KB`);
