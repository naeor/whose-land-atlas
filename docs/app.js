/* Whose Land? — digital atlas. No dependencies.
 *
 * Coordinates: every historical and geographic shape is drawn in the printed
 * atlas's own page space (792 × 612 pt, equirectangular at 42.5°N), produced by
 * scripts/build.mjs from the GeoJSON. One matrix moves the whole world group, so
 * no layer is ever scaled or placed on its own. Symbols and labels sit in a
 * screen-space overlay that is re-positioned from the same matrix.
 */
"use strict";

(async function () {
  const NS = "http://www.w3.org/2000/svg";
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const h = (html) => {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const app = $("#app");
  const atlas = await (await fetch("atlas.json?v=" + ((document.querySelector("script[src*='app.js']") || {}).src || "").split("v=")[1], { cache: "no-cache" })).json();
  const LAYERS = atlas.layers;
  const L = Object.fromEntries(LAYERS.map((l) => [l.id, l]));
  const COMBOS = atlas.combinations;
  const SRC = Object.fromEntries(atlas.sources.map((s) => [s.id, s]));
  const IDS = LAYERS.map((l) => l.id);
  const DEFAULT = "B+D";
  const frame = atlas.frame;
  const PJ = atlas.projection;

  const color = Object.fromEntries(IDS.map((id) => [id, getComputedStyle(document.documentElement).getPropertyValue("--" + id).trim()]));

  // Short descriptive names for map features (derived from the data's own terms).
  const featureName = {
    A: { region: ["Western restriction portion"], boundary: ["Proclamation segment (schematic)"] },
    B: { region: ["U.S. claim, Art. II", "U.S. claim, Art. II"], boundary: ["Mississippi line", "Lake route (approximate midwater)"] },
    C: {
      region: ["Band 45°–43°N, central corridor", "Band 43°–41°N, central corridor", "Band 41°N to the Ohio, central corridor"],
      boundary: ["Meridian through the Falls of the Ohio (≈85.76°W)", "Meridian through the Kanawha mouth (≈82.15°W)", "Band line 41°N", "Band line 43°N", "Approximate 39°N line"],
    },
    D: { region: ["Ceded portion, mapped Ohio area"], boundary: ["General line, Art. III (bends approximate)"] },
  };
  const kindName = { region: "Area", boundary: "Line", site: "Place" };

  // ------------------------------------------------------------------ state
  const state = {
    active: new Set(),
    fill: 1,
    layerFill: Object.fromEntries(IDS.map((id) => [id, 1])),
    view: { k: 1, x: 0, y: 0 },
    fitK: 1,
    panel: { type: "reading" }, // reading | layer | site | hits | custom
    selected: null, // {layer, kind, index}
    reading: null,
  };

  // ------------------------------------------------------------------ svg scaffold
  const svg = $("#map");
  const defs = el("defs", {}, svg);
  const world = el("g", { class: "world" }, svg);
  const overlay = el("g", { class: "overlay" }, svg);

  el("clipPath", { id: "clip-frame" }, defs).appendChild(el("rect", { x: frame.x, y: frame.y, width: frame.w, height: frame.h }));

  // Hatch patterns follow the printed cards: A “\”, B “/”, C vertical, D cross.
  // Tile is in screen pixels; patternTransform keeps the density constant while zooming.
  const hatch = {
    A: { s: 7, d: "M0 0L7 7M-1 6L1 8M6 -1L8 1" },
    B: { s: 7, d: "M0 7L7 0M-1 1L1 -1M6 8L8 6" },
    C: { s: 6, d: "M3 0V6" },
    D: { s: 8, d: "M0 0L8 8M0 8L8 0" },
  };
  const patterns = {};
  for (const id of ["A", "B", "C", "D"]) {
    const p = el("pattern", { id: "pat-" + id, patternUnits: "userSpaceOnUse", width: hatch[id].s, height: hatch[id].s }, defs);
    el("rect", { width: hatch[id].s, height: hatch[id].s, fill: color[id], "fill-opacity": 0.1 }, p);
    // the two widest areas (A, B) are drawn lighter so smaller layers stay readable on top
    el("path", { d: hatch[id].d, stroke: color[id], "stroke-width": id === "D" ? 0.75 : 0.85, "stroke-opacity": { A: 0.5, B: 0.46, C: 0.6, D: 0.66 }[id], fill: "none" }, p);
    patterns[id] = p;
  }

  // Base: the sheet of the study frame, graticule, modern water.
  const base = el("g", { "clip-path": "url(#clip-frame)" }, world);
  el("rect", { class: "paper", x: frame.x, y: frame.y, width: frame.w, height: frame.h }, base);
  const lonX = (lon) => PJ.mx + (lon - PJ.lon0) * PJ.cos * PJ.s;
  const latY = (lat) => PJ.pageH - (PJ.my + (lat - PJ.lat0) * PJ.s);
  const toLonLat = (x, y) => [PJ.lon0 + (x - PJ.mx) / (PJ.cos * PJ.s), PJ.lat0 + (PJ.pageH - y - PJ.my) / PJ.s];
  for (const lon of atlas.graticule.lons) el("path", { class: "grat", d: `M${lonX(lon)} ${frame.y}V${frame.y + frame.h}` }, base);
  for (const lat of atlas.graticule.lats) el("path", { class: "grat", d: `M${frame.x} ${latY(lat)}H${frame.x + frame.w}` }, base);
  for (const lake of atlas.basemap.lakes) el("path", { class: "lake", d: lake.d }, base);
  for (const r of atlas.basemap.rivers) el("path", { class: "river", d: r.d }, base);

  // History: all areas below all lines, older below newer.
  const hist = el("g", { "clip-path": "url(#clip-frame)" }, world);
  const gFill = {}, gLine = {};
  const regionEls = {}, boundaryEls = {};
  const areaRoot = el("g", {}, hist);
  const lineRoot = el("g", {}, hist);
  for (const l of LAYERS) {
    if (!l.regions.length && !l.boundaries.length) continue;
    gFill[l.id] = el("g", { class: "ly off", "data-layer": l.id }, areaRoot);
    regionEls[l.id] = l.regions.map((r) => el("path", { class: "region", d: r.d, fill: `url(#pat-${l.id})` }, gFill[l.id]));
    gLine[l.id] = el("g", { class: "ly off", "data-layer": l.id }, lineRoot);
    boundaryEls[l.id] = l.boundaries.map((b) => el("path", { class: `bnd bnd-${l.id}`, d: b.d }, gLine[l.id]));
  }
  el("rect", { class: "frame-line", x: frame.x, y: frame.y, width: frame.w, height: frame.h }, world);

  // ------------------------------------------------------------------ overlay (screen space)
  const ov = {
    ticks: el("g", {}, overlay),
    grat: el("g", {}, overlay),
    water: el("g", {}, overlay),
    places: el("g", {}, overlay),
    sym: el("g", {}, overlay),
    labels: el("g", {}, overlay),
    sel: el("g", {}, overlay),
  };
  const tickGroups = { B: el("g", { class: "ly off" }, ov.ticks), D: el("g", { class: "ly off" }, ov.ticks) };

  const gratLabels = [];
  for (const lon of atlas.graticule.lons) {
    const t = el("text", { class: "lbl-grat", "text-anchor": "middle" }, ov.grat);
    t.textContent = `${Math.abs(lon)}°W`;
    gratLabels.push({ t, x: lonX(lon), y: frame.y, kind: "top" });
  }
  for (const lat of atlas.graticule.lats) {
    const t = el("text", { class: "lbl-grat", "text-anchor": "end" }, ov.grat);
    t.textContent = `${lat}°N`;
    gratLabels.push({ t, x: frame.x, y: latY(lat), kind: "left" });
  }
  const crosses = [[frame.x, frame.y], [frame.x + frame.w, frame.y], [frame.x, frame.y + frame.h], [frame.x + frame.w, frame.y + frame.h]].map(([x, y]) => ({ x, y, p: el("path", { class: "cross" }, ov.grat) }));
  const frameCaption = el("text", { class: "lbl-frame" }, ov.grat);
  frameCaption.textContent = "Study frame 93°–75°W, 37.5°–48.4°N · the frame is not a historical boundary";

  const waterLabels = atlas.basemap.labels.map((lb) => {
    const t = el("text", { class: `halo ${lb.kind === "lake" ? "lbl-lake" : "lbl-river"}`, "text-anchor": "middle" }, ov.water);
    t.textContent = lb.text;
    return { ...lb, t };
  });

  // Places shown on the printed base sheet: the six treaty sites and Pittsburgh.
  const placeLayout = {
    Chicago: { dx: -1, dy: -0.35, anchor: "end" },
    "Fort Wayne": { dx: -0.7, dy: 1, anchor: "end" },
    "Fort Defiance": { dx: 1, dy: 0.15, anchor: "start" },
    Detroit: { dx: 0.8, dy: -0.75, anchor: "start" },
    Mackinac: { dx: 0.9, dy: -0.6, anchor: "start" },
    Vincennes: { dx: 0.9, dy: -0.5, anchor: "start" },
    Pittsburgh: { dx: 1, dy: 0.1, anchor: "start" },
  };
  const places = [
    ...L.E.sites.map((s) => ({ name: s.name, x: s.x, y: s.y, ref: false })),
    ...atlas.basemap.places.map((p) => ({ name: p.name, x: p.x, y: p.y, ref: true, note: p.note })),
  ].map((p) => {
    const dot = el("circle", { class: "place-dot", r: 1.8 }, ov.places);
    const t = el("text", { class: `halo lbl-place${p.ref ? " ref" : ""}` }, ov.labels);
    t.textContent = p.name;
    return { ...p, dot, t, lay: placeLayout[p.name] || { dx: 1, dy: 0, anchor: "start" } };
  });

  // Point symbols. F (larger, punctuated) is drawn beneath E (small ring) at Mackinac;
  // both keep the same coordinates — nothing is displaced.
  const R = { E: 6.5, F: 15 };
  const symF = el("g", { class: "ly off" }, ov.sym);
  const symE = el("g", { class: "ly off" }, ov.sym);
  const fSite = L.F.sites[0];
  const fNode = el("g", { class: "ovl-sym", tabindex: "-1", role: "button", "aria-label": `F, 1796: ${fSite.name}, Sargent's speeches` }, symF);
  el("circle", { class: "sym-F-disk", r: R.F }, fNode);
  el("circle", { class: "sym-F", r: R.F }, fNode);
  for (let i = 0; i < 4; i++) {
    const a = (Math.PI / 2) * i + Math.PI / 4;
    el("circle", { class: "sym-F-dot", r: 1.6, cx: Math.cos(a) * R.F, cy: Math.sin(a) * R.F }, fNode);
  }
  el("circle", { class: "selfocus", r: R.F + 4 }, fNode);
  const eNodes = L.E.sites.map((s, i) => {
    const g = el("g", { class: "ovl-sym", tabindex: "-1", role: "button", "aria-label": `E, 1795: ${s.name}, Greenville Article ${s.article}` }, symE);
    el("circle", { class: "sym-E", r: R.E }, g);
    if (s.article === "IV") {
      const d = R.E * 0.7;
      el("path", { class: "sym-E-x", d: `M${-d} ${-d}L${d} ${d}M${d} ${-d}L${-d} ${d}` }, g);
    }
    el("circle", { class: "selfocus", r: R.E + 4 }, g);
    return g;
  });
  const selRing = el("circle", { class: "selring", r: 10 }, ov.sel);
  selRing.style.display = "none";

  // Ticks along B (open circles) and D (side ticks toward the ceded side).
  function buildTicks() {
    const { k, x: tx, y: ty } = state.view;
    for (const id of ["B", "D"]) {
      const g = tickGroups[id];
      g.replaceChildren();
      const step = id === "B" ? 26 : 11;
      for (const b of L[id].boundaries) {
        let carry = step / 2;
        for (let i = 1; i < b.pts.length; i++) {
          const ax = b.pts[i - 1][0] * k + tx, ay = b.pts[i - 1][1] * k + ty;
          const bx = b.pts[i][0] * k + tx, by = b.pts[i][1] * k + ty;
          const len = Math.hypot(bx - ax, by - ay);
          if (!len) continue;
          const ux = (bx - ax) / len, uy = (by - ay) / len;
          let s = carry;
          for (; s < len; s += step) {
            const px = ax + ux * s, py = ay + uy * s;
            if (!inFrameScreen(px, py)) continue;
            if (id === "B") el("circle", { class: "tick-B", cx: px.toFixed(1), cy: py.toFixed(1), r: 2.3 }, g);
            else {
              // left of travel direction = ceded side (east, then south) for the Greenville line
              const nx = uy, ny = -ux;
              el("path", { class: "tick-D", d: `M${px.toFixed(1)} ${py.toFixed(1)}l${(nx * 5).toFixed(1)} ${(ny * 5).toFixed(1)}` }, g);
            }
          }
          carry = s - len;
        }
      }
    }
  }
  function inFrameScreen(px, py) {
    const { k, x, y } = state.view;
    return px >= frame.x * k + x && px <= (frame.x + frame.w) * k + x && py >= frame.y * k + y && py <= (frame.y + frame.h) * k + y;
  }

  // ------------------------------------------------------------------ view
  let W = 0, H = 0;
  const pad = () => (W < 560 ? { l: 36, r: 12, t: 22, b: 16 } : { l: 42, r: 30, t: 30, b: 48 });
  function fitView() {
    const p = pad();
    const k = Math.min((W - p.l - p.r) / frame.w, (H - p.t - p.b) / frame.h);
    const x = p.l + (W - p.l - p.r - frame.w * k) / 2 - frame.x * k;
    const y = p.t + (H - p.t - p.b - frame.h * k) / 2 - frame.y * k;
    return { k, x, y };
  }
  const K_MAX = 7;
  function clampView(v) {
    const fit = fitView();
    const k = Math.min(Math.max(v.k, fit.k), fit.k * K_MAX);
    if (k <= fit.k * 1.001) return fit;
    const fw = frame.w * k, fh = frame.h * k;
    const m = 24;
    let x = v.x, y = v.y;
    x = Math.min(x, m - frame.x * k);
    x = Math.max(x, W - m - (frame.x * k + fw));
    y = Math.min(y, m - frame.y * k);
    y = Math.max(y, H - m - (frame.y * k + fh));
    if (fw < W - 2 * m) x = (W - fw) / 2 - frame.x * k;
    if (fh < H - 2 * m) y = (H - fh) / 2 - frame.y * k;
    return { k, x, y };
  }
  let rafPending = false;
  function setView(v, { animate = false } = {}) {
    v = clampView(v);
    if (animate && !reduceMotion.matches) return animateView(v);
    state.view = v;
    schedule();
  }
  function schedule() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      applyView();
    });
  }
  let anim = null;
  function animateView(to) {
    const from = { ...state.view };
    const t0 = performance.now();
    const dur = 260;
    cancelAnimationFrame(anim);
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      const e = ease(t);
      // interpolate scale geometrically so the motion feels even
      const k = from.k * Math.pow(to.k / from.k, e);
      const fx = (W / 2 - from.x) / from.k, fy = (H / 2 - from.y) / from.k;
      const tx = (W / 2 - to.x) / to.k, ty = (H / 2 - to.y) / to.k;
      const cx = fx + (tx - fx) * e, cy = fy + (ty - fy) * e;
      state.view = { k, x: W / 2 - cx * k, y: H / 2 - cy * k };
      applyView();
      if (t < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }
  function applyView() {
    const { k, x, y } = state.view;
    world.setAttribute("transform", `matrix(${k} 0 0 ${k} ${x} ${y})`);
    for (const id in patterns) patterns[id].setAttribute("patternTransform", `scale(${1 / k})`);
    const S = (wx, wy) => [wx * k + x, wy * k + y];
    for (const g of gratLabels) {
      const [sx, sy] = S(g.x, g.y);
      if (g.kind === "top") { g.t.setAttribute("x", sx.toFixed(1)); g.t.setAttribute("y", (sy - 9).toFixed(1)); }
      else { g.t.setAttribute("x", (sx - 8).toFixed(1)); g.t.setAttribute("y", (sy + 3.5).toFixed(1)); }
      const underTools = g.kind === "top" && sx > W - 70 && sy < 200; // keep clear of the zoom toolbar
      g.t.style.display = sx < 0 || sx > W || sy < 0 || sy > H || underTools ? "none" : "";
    }
    for (const c of crosses) {
      const [sx, sy] = S(c.x, c.y);
      c.p.setAttribute("d", `M${sx - 7} ${sy}h14M${sx} ${sy - 7}v14`);
    }
    const [fx0, fy1] = S(frame.x, frame.y + frame.h);
    frameCaption.setAttribute("x", Math.max(8, fx0).toFixed(1));
    frameCaption.setAttribute("y", (fy1 + 16).toFixed(1));
    frameCaption.style.display = fy1 + 16 > H - 4 || W < 560 ? "none" : "";
    for (const w of waterLabels) {
      const [sx, sy] = S(w.x, w.y);
      w.t.setAttribute("transform", `translate(${sx.toFixed(1)} ${sy.toFixed(1)})${w.rotate ? ` rotate(${w.rotate})` : ""}`);
    }
    const eOn = state.active.has("E"), fOn = state.active.has("F");
    for (const p of places) {
      const [sx, sy] = S(p.x, p.y);
      p.dot.setAttribute("cx", sx.toFixed(1));
      p.dot.setAttribute("cy", sy.toFixed(1));
      let r = 3;
      if (!p.ref && eOn) r = R.E;
      if (p.name === "Mackinac" && fOn) r = R.F;
      const off = r + 5;
      p.t.setAttribute("x", (sx + p.lay.dx * off).toFixed(1));
      p.t.setAttribute("y", (sy + p.lay.dy * off + (p.lay.dy > 0.5 ? 9 : p.lay.dy < -0.3 ? 0 : 4)).toFixed(1));
      p.t.setAttribute("text-anchor", p.lay.anchor);
      const vis = inFrameScreen(sx, sy);
      p.dot.style.display = p.t.style.display = vis ? "" : "none";
    }
    const [fsx, fsy] = S(fSite.x, fSite.y);
    fNode.setAttribute("transform", `translate(${fsx.toFixed(1)} ${fsy.toFixed(1)})`);
    L.E.sites.forEach((s, i) => {
      const [sx, sy] = S(s.x, s.y);
      eNodes[i].setAttribute("transform", `translate(${sx.toFixed(1)} ${sy.toFixed(1)})`);
    });
    buildTicks();
    placeSelRing();
    updateToolState();
  }
  function updateToolState() {
    const fit = fitView();
    $('[data-zoom="out"]').disabled = state.view.k <= fit.k * 1.001;
    $('[data-zoom="reset"]').disabled = state.view.k <= fit.k * 1.001;
    $('[data-zoom="in"]').disabled = state.view.k >= fit.k * K_MAX * 0.999;
  }
  function zoomAt(factor, cx = W / 2, cy = H / 2, animate = false) {
    const { k, x, y } = state.view;
    const fit = fitView();
    const nk = Math.min(Math.max(k * factor, fit.k), fit.k * K_MAX);
    const wx = (cx - x) / k, wy = (cy - y) / k;
    setView({ k: nk, x: cx - wx * nk, y: cy - wy * nk }, { animate });
  }

  const ro = new ResizeObserver(() => {
    const r = svg.getBoundingClientRect();
    const wasFit = state.view.k <= state.fitK * 1.001;
    const center = W ? [(W / 2 - state.view.x) / state.view.k, (H / 2 - state.view.y) / state.view.k] : null;
    const rel = state.view.k / state.fitK;
    W = r.width; H = r.height;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const fit = fitView();
    state.fitK = fit.k;
    if (wasFit || !center) state.view = fit;
    else {
      const k = fit.k * rel;
      state.view = clampView({ k, x: W / 2 - center[0] * k, y: H / 2 - center[1] * k });
    }
    applyView();
  });
  ro.observe(svg);

  // ------------------------------------------------------------------ pointer: pan, pinch, hover, click
  const pointers = new Map();
  let drag = null;
  let moved = false;
  svg.addEventListener("pointerdown", (e) => {
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY, v: { ...state.view } };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2], v: { ...state.view } };
    }
    hideTip();
  });
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === "mouse") hover(e.clientX - r.left, e.clientY - r.top);
      return;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!drag) return;
    if (pointers.size >= 2 && drag.pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = [(a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top];
      const f = d / drag.pinch;
      const v0 = drag.v;
      const m0 = [drag.mid[0] - r.left, drag.mid[1] - r.top];
      const wx = (m0[0] - v0.x) / v0.k, wy = (m0[1] - v0.y) / v0.k;
      const k = v0.k * f;
      moved = true;
      setView({ k, x: mid[0] - wx * k, y: mid[1] - wy * k });
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    svg.classList.add("is-dragging");
    setView({ k: drag.v.k, x: drag.v.x + dx, y: drag.v.y + dy });
  });
  const endPointer = (e) => {
    const wasSingle = pointers.size === 1;
    pointers.delete(e.pointerId);
    svg.classList.remove("is-dragging");
    if (pointers.size === 1) {
      const [p] = [...pointers.values()];
      drag = { x: p.x, y: p.y, v: { ...state.view } };
      return;
    }
    if (pointers.size === 0) {
      drag = null;
      if (wasSingle && !moved && e.type === "pointerup") {
        const r = svg.getBoundingClientRect();
        pick(e.clientX - r.left, e.clientY - r.top);
      }
    }
  };
  svg.addEventListener("pointerup", endPointer);
  svg.addEventListener("pointercancel", endPointer);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hideTip(); });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022));
    zoomAt(f, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  svg.addEventListener("dblclick", (e) => {
    const r = svg.getBoundingClientRect();
    zoomAt(e.shiftKey ? 0.5 : 2, e.clientX - r.left, e.clientY - r.top, true);
  });
  svg.addEventListener("keydown", (e) => {
    const step = 60;
    const v = state.view;
    if (e.key === "+" || e.key === "=") zoomAt(1.5, W / 2, H / 2, true);
    else if (e.key === "-" || e.key === "_") zoomAt(1 / 1.5, W / 2, H / 2, true);
    else if (e.key === "0") setView(fitView(), { animate: true });
    else if (e.key === "ArrowLeft") setView({ ...v, x: v.x + step });
    else if (e.key === "ArrowRight") setView({ ...v, x: v.x - step });
    else if (e.key === "ArrowUp") setView({ ...v, y: v.y + step });
    else if (e.key === "ArrowDown") setView({ ...v, y: v.y - step });
    else return;
    e.preventDefault();
  });
  document.querySelectorAll("[data-zoom]").forEach((b) =>
    b.addEventListener("click", () => {
      const z = b.dataset.zoom;
      if (z === "in") zoomAt(1.6, W / 2, H / 2, true);
      else if (z === "out") zoomAt(1 / 1.6, W / 2, H / 2, true);
      else setView(fitView(), { animate: true });
    }),
  );

  // ------------------------------------------------------------------ hit testing (geometry, not DOM order)
  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distSeg(px, py, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
  }
  function hitsAt(sx, sy) {
    const { k, x, y } = state.view;
    const wx = (sx - x) / k, wy = (sy - y) / k;
    const out = [];
    if (!inFrameScreen(sx, sy)) return { out, wx, wy, inFrame: false };
    const touch = matchMedia("(pointer: coarse)").matches ? 1.6 : 1;
    // points first: they are the smallest targets
    if (state.active.has("E")) L.E.sites.forEach((s, i) => { if (Math.hypot(s.x * k + x - sx, s.y * k + y - sy) <= (R.E + 5) * touch) out.push({ layer: "E", kind: "site", index: i }); });
    if (state.active.has("F") && Math.hypot(fSite.x * k + x - sx, fSite.y * k + y - sy) <= (R.F + 4) * touch) out.push({ layer: "F", kind: "site", index: 0 });
    for (const id of ["D", "C", "B", "A"]) {
      if (!state.active.has(id)) continue;
      L[id].boundaries.forEach((b, i) => {
        for (let j = 1; j < b.pts.length; j++) if (distSeg(wx, wy, b.pts[j - 1], b.pts[j]) * k <= 5 * touch) { out.push({ layer: id, kind: "boundary", index: i }); break; }
      });
      L[id].regions.forEach((r, i) => { if (r.rings.some((ring) => pointInRing(wx, wy, ring)) && !out.some((o) => o.layer === id && o.kind === "region" && featureName[id].region[o.index] === featureName[id].region[i])) out.push({ layer: id, kind: "region", index: i }); });
    }
    return { out, wx, wy, inFrame: true };
  }
  const hitLabel = (h) => (h.kind === "site" ? L[h.layer].sites[h.index].name : featureName[h.layer][h.kind][h.index]);
  const hitKind = (h) => {
    if (h.kind === "site" && h.layer === "E") return L.E.sites[h.index].article === "IV" ? "Greenville Art. IV exception · 1795" : "Greenville Art. III site · 1795";
    if (h.kind === "site" && h.layer === "F") return "Sargent's speeches · 1796";
    return `${L[h.layer].title} · ${L[h.layer].year}`;
  };

  const tip = $("#tip");
  let tipKey = "";
  function hover(sx, sy) {
    const { out } = hitsAt(sx, sy);
    svg.classList.toggle("is-hot", out.length > 0);
    if (!out.length) return hideTip();
    const key = out.map((o) => o.layer + o.kind + o.index).join("|");
    if (key !== tipKey) {
      tipKey = key;
      tip.replaceChildren(h(`<ul>${out.slice(0, 6).map((o) => `<li><span class="lt" data-c="${o.layer}">${o.layer}</span><span>${esc(hitLabel(o))}</span></li>`).join("")}</ul><p class="hint">${out.length > 1 ? "Click to choose a record" : "Click for evidence"}</p>`));
      tip.querySelectorAll("[data-c]").forEach((n) => n.style.setProperty("--c", color[n.dataset.c]));
    }
    tip.hidden = false;
    const cw = tip.offsetWidth, ch = tip.offsetHeight;
    let tx = sx + 14, ty = sy + 16;
    if (tx + cw > W - 8) tx = sx - cw - 12;
    if (ty + ch > H - 8) ty = sy - ch - 12;
    tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
  }
  function hideTip() { tip.hidden = true; tipKey = ""; svg.classList.remove("is-hot"); }

  function pick(sx, sy) {
    const { out, wx, wy, inFrame } = hitsAt(sx, sy);
    hideTip();
    if (!inFrame) return;
    if (out.length === 1) return openFeature(out[0]);
    const [lon, lat] = toLonLat(wx, wy);
    showPanel({ type: "hits", hits: out, lon, lat });
    unfocus();
  }

  // Keyboard access to point symbols
  fNode.addEventListener("click", () => openFeature({ layer: "F", kind: "site", index: 0 }));
  eNodes.forEach((n, i) => n.addEventListener("click", () => openFeature({ layer: "E", kind: "site", index: i })));
  [fNode, ...eNodes].forEach((n) => n.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); n.dispatchEvent(new Event("click")); } }));
  // pointer clicks on symbols are already handled by geometry; stop double handling
  [fNode, ...eNodes].forEach((n) => n.addEventListener("pointerup", (e) => e.stopPropagation(), true));

  // ------------------------------------------------------------------ selection highlight
  function placeSelRing() {
    const s = state.selected;
    for (const id in regionEls) regionEls[id].forEach((p, i) => p.classList.toggle("dim", !!s && s.kind === "region" && s.layer === id && featureName[id].region[i] !== featureName[id].region[s.index]));
    for (const id in boundaryEls) boundaryEls[id].forEach((p, i) => p.classList.toggle("hl", !!s && s.kind === "boundary" && s.layer === id && s.index === i));
    if (s && s.kind === "site" && state.active.has(s.layer)) {
      const site = L[s.layer].sites[s.index];
      const { k, x, y } = state.view;
      selRing.setAttribute("cx", (site.x * k + x).toFixed(1));
      selRing.setAttribute("cy", (site.y * k + y).toFixed(1));
      selRing.setAttribute("r", (s.layer === "F" ? R.F : R.E) + 5);
      selRing.style.display = "";
    } else selRing.style.display = "none";
  }

  // ------------------------------------------------------------------ layer visibility
  function applyLayers() {
    for (const id of IDS) {
      const on = state.active.has(id);
      for (const g of [gFill[id], gLine[id], tickGroups[id], id === "E" ? symE : null, id === "F" ? symF : null]) {
        if (!g) continue;
        g.classList.toggle("on", on);
        g.classList.toggle("off", !on);
      }
      if (gFill[id]) gFill[id].style.opacity = Math.min(1, state.fill * state.layerFill[id]);
      if (gFill[id]) for (const p of patterns[id].children) if (p.tagName === "rect") p.setAttribute("fill-opacity", (0.1 * Math.max(1, state.fill * state.layerFill[id])).toFixed(3));
    }
    eNodes.forEach((n) => n.setAttribute("tabindex", state.active.has("E") ? "0" : "-1"));
    fNode.setAttribute("tabindex", state.active.has("F") ? "0" : "-1");
    for (const p of places) p.t.classList.toggle("strong", !p.ref && state.active.has("E") || (p.name === "Mackinac" && state.active.has("F")));
    document.querySelectorAll("[data-toggle]").forEach((b) => b.setAttribute("aria-pressed", state.active.has(b.dataset.toggle)));
    document.querySelectorAll("[data-reading]").forEach((b) => b.setAttribute("aria-pressed", state.reading === b.dataset.reading));
    applyView();
  }
  const sameSet = (a, b) => a.size === b.length && b.every((x) => a.has(x));
  const matchReading = () => (COMBOS.find((c) => sameSet(state.active, c.stack)) || {}).key || null;

  function setLayers(ids, { fromReading = null } = {}) {
    state.active = new Set(ids);
    state.reading = fromReading || matchReading();
    if (state.selected && !state.active.has(state.selected.layer)) state.selected = null;
    applyLayers();
    writeHash();
  }
  function toggleLayer(id) {
    const next = new Set(state.active);
    next.has(id) ? next.delete(id) : next.add(id);
    setLayers([...next]);
    const p = state.panel.type;
    if (p === "reading" || p === "custom" || p === "hits") showPanel(state.reading ? { type: "reading", key: state.reading } : { type: "custom" });
  }
  function openReading(key, { focusPanel = false, userAct = true } = {}) {
    const c = COMBOS.find((x) => x.key === key);
    if (!c) return;
    state.selected = null;
    setLayers(c.stack, { fromReading: key });
    showPanel({ type: "reading", key }, { focusPanel });
    if (userAct) unfocus();
  }
  function openLayer(id, opts) { state.selected = null; placeSelRing(); showPanel({ type: "layer", id }, opts); unfocus(); }
  function openFeature(hit) {
    state.selected = hit;
    placeSelRing();
    if (hit.kind === "site") showPanel({ type: "site", hit });
    else showPanel({ type: "layer", id: hit.layer, hit });
    unfocus();
  }

  // ------------------------------------------------------------------ swatches (legend samples, same drawing rules as the map)
  let swatchSeq = 0;
  function swatch(id, w = 30, hgt = 24) {
    const c = color[id];
    const pid = `sw-${id}-${++swatchSeq}`;
    const hs = hatch[id];
    let inner = "";
    if (hs) {
      inner += `<defs><pattern id="${pid}" patternUnits="userSpaceOnUse" width="${hs.s}" height="${hs.s}"><rect width="${hs.s}" height="${hs.s}" fill="${c}" fill-opacity=".12"/><path d="${hs.d}" stroke="${c}" stroke-width=".9" stroke-opacity=".75" fill="none"/></pattern></defs>`;
      inner += `<rect width="${w}" height="${hgt}" fill="url(#${pid})"/>`;
      const line = { A: `stroke-dasharray="5 3"`, B: "", C: `stroke-dasharray="0.1 4" stroke-linecap="round" stroke-width="2.2"`, D: "" }[id];
      inner += `<path d="M${w * 0.72} 0V${hgt}" stroke="${c}" stroke-width="1.7" fill="none" ${line}/>`;
      if (id === "B") inner += `<circle cx="${w * 0.72}" cy="${hgt / 2}" r="2.2" fill="#fcfcfa" stroke="${c}" stroke-width="1.1"/>`;
      if (id === "D") inner += [5, 11, 17].map((yy) => `<path d="M${w * 0.72} ${yy}h4" stroke="${c}" stroke-width="1.2"/>`).join("");
    } else if (id === "E") {
      inner += `<circle cx="${w / 2 - 5}" cy="${hgt / 2}" r="5" fill="none" stroke="${c}" stroke-width="1.5"/><circle cx="${w / 2 - 5}" cy="${hgt / 2}" r="1.4" fill="${c}"/><circle cx="${w / 2 + 7}" cy="${hgt / 2}" r="5" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M${w / 2 + 3.6} ${hgt / 2 - 3.4}l6.8 6.8m0 -6.8l-6.8 6.8" stroke="${c}" stroke-width="1.3"/>`;
    } else if (id === "F") {
      const r = 9;
      inner += `<circle cx="${w / 2}" cy="${hgt / 2}" r="${r}" fill="${c}" fill-opacity=".14"/><circle cx="${w / 2}" cy="${hgt / 2}" r="${r}" fill="none" stroke="${c}" stroke-width="1.7" stroke-dasharray="3.5 2.2"/>` + [0, 1, 2, 3].map((i) => { const a = Math.PI / 2 * i + Math.PI / 4; return `<circle cx="${(w / 2 + Math.cos(a) * r).toFixed(1)}" cy="${(hgt / 2 + Math.sin(a) * r).toFixed(1)}" r="1.3" fill="${c}"/>`; }).join("");
    }
    return `<span class="swatch" aria-hidden="true"><svg viewBox="0 0 ${w} ${hgt}">${inner}</svg></span>`;
  }

  // ------------------------------------------------------------------ rail
  const ICON_INFO = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.25"/><path d="M10 9v4.5M10 6.4v.1"/></svg>`;
  const ICON_EXT = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5H3.5v9h9v-3M9.5 2.5h4v4M13.5 2.5 7.5 8.5"/></svg>`;
  const ICON_BACK = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>`;
  const ICON_CHEV = `<svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>`;

  const readingList = $("#readingList");
  readingList.append(h(COMBOS.map((c) => `
    <button type="button" class="row rrow" data-reading="${c.key}" aria-pressed="false">
      <span class="stack"><span><span class="key">${c.stack.join(" + ")}</span><span class="stackmarks">${c.stack.map((s) => `<i data-c="${s}"></i>`).join("")}</span></span></span>
      <span class="title">${esc(c.title)}</span>
    </button>`).join("")));
  readingList.addEventListener("click", (e) => {
    const b = e.target.closest("[data-reading]");
    if (b) openReading(b.dataset.reading, { focusPanel: isPhone() });
  });

  const layerList = $("#layerList");
  layerList.append(h(LAYERS.map((l) => `
    <div class="lrow-wrap" data-lrow="${l.id}">
      <button type="button" class="row lrow" data-toggle="${l.id}" aria-pressed="false" aria-label="Layer ${l.id}, ${l.year}: ${esc(l.title)}">
        ${swatch(l.id)}
        <span class="meta"><span class="yr" data-c="${l.id}"><b>${l.id}</b>${l.year}</span><span class="title">${esc(l.title)}</span></span>
        <span class="check" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6l4.5-5"/></svg></span>
      </button>
      <button type="button" class="info" data-layerinfo="${l.id}" aria-label="About layer ${l.id}: evidence and limits">${ICON_INFO}</button>
    </div>`).join("")));
  layerList.addEventListener("click", (e) => {
    const t = e.target.closest("[data-toggle]");
    if (t) return toggleLayer(t.dataset.toggle);
    const i = e.target.closest("[data-layerinfo]");
    if (i) openLayer(i.dataset.layerinfo, { focusPanel: isPhone() });
  });

  const chips = $("#chips");
  chips.append(h(LAYERS.map((l) => `<button type="button" class="chip" data-toggle="${l.id}" data-c="${l.id}" aria-pressed="false" aria-label="Layer ${l.id}, ${l.year}: ${esc(l.title)}">${l.id}<small>${l.year}</small></button>`).join("")));
  chips.addEventListener("click", (e) => { const t = e.target.closest("[data-toggle]"); if (t) toggleLayer(t.dataset.toggle); });

  const fill = $("#fill"), fillOut = $("#fillOut");
  const syncFill = () => {
    state.fill = fill.value / 100;
    fillOut.textContent = `${fill.value}%`;
    fill.style.setProperty("--v", `${(fill.value / fill.max) * 100}%`);
    applyLayers();
  };
  fill.addEventListener("input", syncFill);
  $("#clearAll").addEventListener("click", () => { state.selected = null; setLayers([]); showPanel({ type: "custom" }); });
  $("#resetAll").addEventListener("click", () => {
    fill.value = 100;
    for (const id of IDS) state.layerFill[id] = 1;
    syncFill();
    setView(fitView(), { animate: true });
    openReading(DEFAULT);
  });

  const paintC = (root = document) => root.querySelectorAll("[data-c]").forEach((n) => n.style.setProperty("--c", color[n.dataset.c]));
  paintC();

  // ------------------------------------------------------------------ inspector
  const insp = $("#insp");
  const inspector = $("#inspector");
  const lchip = (id, tag = "button") => `<${tag} ${tag === "button" ? `type="button" data-layerinfo="${id}"` : ""} class="lchip" data-c="${id}"><span class="dot${id === "E" ? " e" : ""}">${id}</span>${L[id].year} · ${esc(L[id].title)}</${tag}>`;
  const srcRow = (id, feat) => {
    const s = SRC[id];
    if (!s) return "";
    return `<li class="src${feat ? " feat" : ""}"><span class="sid">${id}</span><div><p class="st">${esc(s.title)}</p><p class="sm">${esc(typeLabel(s.record_type))} · ${esc(s.holding || s.archive)}</p></div><a class="go" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${id} at ${esc(host(s.url))} (new tab)">${ICON_EXT}</a></li>`;
  };
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
  const typeLabel = (t) => ({ "primary manuscript": "Primary manuscript", "primary document or period map": "Primary source", "retrospective historical map": "Retrospective map (1919)", "modern physical data": "Modern reference data" })[t] || t;
  const back = (label = "Back to reading") => `<button type="button" class="crumb" data-back>${ICON_BACK}${esc(label)}</button>`;
  let history = [];

  function showPanel(p, { focusPanel = false, push = true } = {}) {
    if (push && state.panel && (p.type !== state.panel.type || JSON.stringify(p) !== JSON.stringify(state.panel))) {
      if (p.type === "reading" || p.type === "custom") history = [];
      else history.push(state.panel);
      history = history.slice(-8);
    }
    state.panel = p;
    let html = "";
    if (p.type === "reading") html = readingHTML(COMBOS.find((c) => c.key === p.key));
    else if (p.type === "custom") html = customHTML();
    else if (p.type === "layer") html = layerHTML(L[p.id], p.hit);
    else if (p.type === "site") html = siteHTML(p.hit);
    else if (p.type === "hits") html = hitsHTML(p);
    insp.replaceChildren(h(html));
    paintC(insp);
    insp.classList.remove("enter");
    if (!reduceMotion.matches) { void insp.offsetWidth; insp.classList.add("enter"); }
    inspector.scrollTop = 0;
    const lf = insp.querySelector("[data-layerfill]");
    if (lf) {
      const id = lf.dataset.layerfill;
      const sync = () => { state.layerFill[id] = lf.value / 100; lf.style.setProperty("--v", `${(lf.value / lf.max) * 100}%`); insp.querySelector("#lfOut").textContent = `${lf.value}%`; applyLayers(); };
      lf.addEventListener("input", sync);
      lf.style.setProperty("--v", `${(lf.value / lf.max) * 100}%`);
    }
    document.querySelectorAll(".lrow-wrap").forEach((w) => w.classList.toggle("is-current", p.type === "layer" && w.dataset.lrow === p.id));
    if (isPhone()) {
      setTab("reading");
      if (focusPanel) {
        const top = inspector.getBoundingClientRect().top + scrollY - $(".stage").offsetHeight - 8;
        if (scrollY > top || focusPanel) scrollTo({ top: Math.max(0, top), behavior: reduceMotion.matches ? "auto" : "smooth" });
      }
    }
    writeHash();
  }
  insp.addEventListener("click", (e) => {
    const t = e.target;
    const li = t.closest("[data-layerinfo]");
    if (li) return openLayer(li.dataset.layerinfo);
    const rd = t.closest("[data-goreading]");
    if (rd) return openReading(rd.dataset.goreading);
    const hb = t.closest("[data-hit]");
    if (hb) return openFeature(JSON.parse(hb.dataset.hit));
    const tg = t.closest("[data-panel-toggle]");
    if (tg) { toggleLayer(tg.dataset.panelToggle); return showPanel({ ...state.panel }, { push: false }); }
    if (t.closest("[data-back]")) {
      const prev = history.pop();
      return showPanel(prev || (state.reading ? { type: "reading", key: state.reading } : { type: "custom" }), { push: false });
    }
    const op = t.closest("[data-open]");
    if (op) openSheet(op.dataset.open, op.dataset.section);
  });

  function readingHTML(c) {
    const i = COMBOS.indexOf(c);
    const prev = COMBOS[i - 1], next = COMBOS[i + 1];
    return `
      <header class="ihead">
        <p class="eyebrow">Reading ${i + 1} of ${COMBOS.length} · stack ${c.stack.join(" + ")}</p>
        <h2>${esc(c.title)}</h2>
      </header>
      <div class="stackline">${c.stack.map((id) => lchip(id)).join("")}</div>
      <dl class="qa">
        <div><dt>Historical question</dt><dd class="q">${esc(c.question)}</dd></div>
        <div><dt>Observation</dt><dd>${esc(c.observation)}</dd></div>
        <div><dt>Interpretation</dt><dd>${esc(c.interpretation)}</dd></div>
        <div><dt>Sources</dt><dd><ul class="srcs">${c.sources.map((s) => srcRow(s, s === "U1")).join("")}</ul></dd></div>
      </dl>
      <nav class="pager" aria-label="Readings">
        <button type="button" data-goreading="${prev ? prev.key : ""}" ${prev ? "" : "disabled"}>‹ ${prev ? prev.stack.join(" + ") : ""}</button>
        <button type="button" data-goreading="${next ? next.key : ""}" ${next ? "" : "disabled"}>${next ? next.stack.join(" + ") : ""} ›</button>
      </nav>`;
  }

  function customHTML() {
    const act = IDS.filter((id) => state.active.has(id));
    if (!act.length)
      return `
      <header class="ihead">
        <p class="eyebrow">Shared ground</p>
        <h2>No historical layers shown</h2>
        <p class="lede">Only the modern reference remains: Natural Earth lakes and rivers inside the study frame. Switch on any layer, or begin with one of the six readings.</p>
      </header>
      <ul class="srcs">${srcRow("G1")}</ul>
      <div class="stackline">${COMBOS.map((c) => `<button type="button" class="lchip" data-goreading="${c.key}">${c.stack.join(" + ")}</button>`).join("")}</div>`;
    return `
      <header class="ihead">
        <p class="eyebrow">Your stack · ${act.join(" + ")}</p>
        <h2>${act.length === 1 ? esc(L[act[0]].title) : `${act.length} layers on one frame`}</h2>
        <p class="lede">${act.length === 1 ? esc(L[act[0]].subtitle) : "This combination is not one of the six printed readings. Each layer keeps its own kind of evidence; overlap on the map does not make them the same kind of claim."}</p>
      </header>
      <ul class="hits">${act.map((id) => `<li><button type="button" class="hit" data-layerinfo="${id}" data-c="${id}"><span class="lt">${id}</span><span><span class="ht">${esc(L[id].title)}</span><br><span class="hk">${L[id].year} · ${esc(L[id].style.semantic)}</span></span>${ICON_CHEV}</button></li>`).join("")}</ul>
      <p class="helper">Click or tap the map to see which records apply at a point.</p>`;
  }

  function legendFor(l) {
    const rows = {
      A: [["area", "Hatched portion west of the line: restriction on colonial grants, within the study frame"], ["line", "Dashed line: schematic Proclamation segment"]],
      B: [["area", "Hatched area: U.S. claim under Article II"], ["line", "Solid line with open circles: Mississippi and lake-route boundary"]],
      C: [["area", "Vertical hatching: proposed central corridor"], ["line", "Dotted lines: proposed meridians and band lines"]],
      D: [["area", "Cross-hatching: ceded claims east and south of the line"], ["line", "Line with ticks: general line; ticks face the ceded side"]],
      E: [["pt", "Ring with centre point: Article III additional cession site"], ["pt", "Ring with X: Article IV exception (Vincennes)"]],
      F: [["pt", "Larger punctuated ring: recorded meeting place, drawn around E’s Mackinac ring"]],
    }[l.id];
    return `<ul class="legend">${rows.map((r) => `<li>${swatch(l.id)}<span>${esc(r[1])}</span></li>`).join("")}</ul>`;
  }

  function layerHTML(l, hit) {
    const on = state.active.has(l.id);
    const pct = Math.round(state.layerFill[l.id] * 100);
    const feat = hit ? `<p class="note"><b>Selected on the map</b>${esc(hitLabel(hit))} — ${kindName[hit.kind].toLowerCase()} of layer ${l.id}.</p>` : "";
    const sites = l.sites.length && l.id === "E" ? `<div><dt>Places</dt><dd><ul class="sitelist">${l.sites.map((s, i) => `<li><button type="button" data-hit='${JSON.stringify({ layer: "E", kind: "site", index: i })}'><span>${esc(s.name)}</span><span class="art">Art. ${s.article}${s.article === "IV" ? " · exception" : ""}</span></button></li>`).join("")}</ul></dd></div>` : "";
    const u1 = l.id === "F" ? `<div><dt>From the research record</dt><dd class="rich">${atlas.notes.u1.map((p) => `<p>${p}</p>`).join("")}</dd></div>` : "";
    return `
      ${history.length ? back("Back") : state.reading ? back() : ""}
      <header class="ihead">
        <p class="eyebrow" data-c="${l.id}">Layer ${l.id} · ${l.year}</p>
        <h2>${esc(l.title)}</h2>
        <p class="lede">${esc(l.subtitle)}</p>
      </header>
      ${feat}
      <div class="ctrlrow">
        <button type="button" class="pill" data-panel-toggle="${l.id}" aria-pressed="${on}">${on ? "Hide on map" : "Show on map"}</button>
        ${l.regions.length ? `<label class="grow"><span class="fill-label">Fill strength <output id="lfOut">${pct}%</output></span><input type="range" min="0" max="150" step="5" value="${pct}" data-layerfill="${l.id}" aria-label="Fill strength, layer ${l.id}"></label>` : ""}
      </div>
      ${legendFor(l)}
      <dl class="qa">
        <div><dt>What it records</dt><dd>${esc(l.meaning)}</dd></div>
        <div><dt>Cartographic decision · research record</dt><dd class="rich"><p>${l.method.decision}</p></dd></div>
        ${sites}
        <div><dt>Limits</dt><dd><p class="note">${esc(l.limit)}</p></dd></div>
        ${u1}
        <div><dt>Evidence</dt><dd><ul class="srcs">${l.evidence.map((s) => srcRow(s, s === "U1")).join("")}</ul></dd></div>
      </dl>`;
  }

  function siteHTML(hit) {
    const l = L[hit.layer];
    const s = l.sites[hit.index];
    const [lon, lat] = s.lonlat;
    const coord = `${lat.toFixed(2)}°N, ${Math.abs(lon).toFixed(2)}°W`;
    const both = s.name === "Mackinac" ? (hit.layer === "E" ? { layer: "F", kind: "site", index: 0 } : { layer: "E", kind: "site", index: L.E.sites.findIndex((x) => x.name === "Mackinac") }) : null;
    let what, src;
    if (hit.layer === "E") {
      what = s.article === "IV"
        ? "Greenville Treaty, Article IV: Vincennes is treated as an exception to the United States’ relinquishment, a different term from the Article III cession sites."
        : "Greenville Treaty, Article III: one of the selected additional cession sites named beyond the general line.";
      src = ["P4"];
    } else {
      what = "Probable site of Winthrop Sargent’s speeches to Anishinaabe (“Chipwas”) and Odawa (“Ottowas”) leaders, 6–7 September 1796, after the Greenville treaty.";
      src = ["U1"];
    }
    return `
      ${history.length ? back("Back") : ""}
      <header class="ihead">
        <p class="eyebrow" data-c="${hit.layer}">Layer ${hit.layer} · ${l.year} · named place</p>
        <h2>${esc(s.name)}</h2>
        <p class="coord">${coord}</p>
      </header>
      <dl class="qa">
        <div><dt>In this layer</dt><dd>${esc(what)}</dd></div>
        <div><dt>Limits</dt><dd><p class="note">${esc(l.limit)}</p></dd></div>
        ${both && state.active.has(both.layer) ? `<div><dt>Same coordinates</dt><dd><ul class="hits"><li><button type="button" class="hit" data-hit='${JSON.stringify(both)}' data-c="${both.layer}"><span class="lt">${both.layer}</span><span><span class="ht">${esc(hitLabel(both))}</span><br><span class="hk">${esc(hitKind(both))}</span></span>${ICON_CHEV}</button></li></ul></dd></div>` : ""}
        <div><dt>Evidence</dt><dd><ul class="srcs">${src.map((x) => srcRow(x, x === "U1")).join("")}</ul></dd></div>
      </dl>
      ${lchip(hit.layer)}`;
  }

  function hitsHTML(p) {
    const coord = `≈ ${p.lat.toFixed(2)}°N, ${Math.abs(p.lon).toFixed(2)}°W`;
    if (!p.hits.length)
      return `
      ${state.reading ? back() : ""}
      <header class="ihead">
        <p class="eyebrow">At this point</p>
        <h2>No record in the shown layers</h2>
        <p class="coord">${coord}</p>
      </header>
      <p class="note"><b>Read with care</b>Blank space on this map does not mean the land was uninhabited or unclaimed. It means none of the switched-on sources is drawn here.</p>`;
    return `
      ${state.reading ? back() : ""}
      <header class="ihead">
        <p class="eyebrow">At this point · ${p.hits.length} records</p>
        <h2>Several layers meet here</h2>
        <p class="coord">${coord}</p>
      </header>
      <ul class="hits">${p.hits.map((o) => `<li><button type="button" class="hit" data-hit='${JSON.stringify(o)}' data-c="${o.layer}"><span class="lt">${o.layer}</span><span><span class="ht">${esc(hitLabel(o))}</span><br><span class="hk">${esc(kindName[o.kind])} · ${esc(hitKind(o))}</span></span>${ICON_CHEV}</button></li>`).join("")}</ul>
      <p class="helper">Each layer is a different kind of evidence. Choose one to read its source and limits.</p>`;
  }

  // ------------------------------------------------------------------ focus map (desktop: hide the reading panel)
  const panelTool = $("#panelTool");
  panelTool.addEventListener("click", () => {
    const on = !app.classList.contains("focus");
    app.classList.toggle("focus", on);
    panelTool.setAttribute("aria-pressed", on);
    panelTool.setAttribute("aria-label", on ? "Show reading panel" : "Hide reading panel");
  });
  const unfocus = () => { if (app.classList.contains("focus")) panelTool.click(); };

  // ------------------------------------------------------------------ phone tabs
  const phoneMQ = matchMedia("(max-width: 759px)");
  const isPhone = () => phoneMQ.matches;
  function setTab(t) {
    app.dataset.tab = t;
    document.querySelectorAll(".tabs [data-tab]").forEach((b) => { b.setAttribute("aria-selected", b.dataset.tab === t); b.tabIndex = b.dataset.tab === t ? 0 : -1; });
  }
  document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  setTab("reading");

  // ------------------------------------------------------------------ sheets: About, Sources & method
  const DL = (path, label, meta) => `<a class="pill" href="${path}" download>${esc(label)} <span class="unit">${esc(meta)}</span></a>`;
  $("#about-body").append(h(`
    <section class="prose">
      <p><strong>Whose Land? Layers of Power in Early North America</strong> is a graphic history project for UCSB HIST 17A, <em>North America Before 1800</em>. It looks at the Great Lakes and Ohio Country between 1763 and 1796.</p>
      <p>The printed atlas is a set of six map cards, A–F, drawn on one shared frame so they can be laid over each other. Each card records a different kind of power: a colonial restriction, an interstate treaty claim, a conditional plan for states, a negotiated cession, places named in a treaty, and a recorded diplomatic meeting.</p>
    </section>
    <section class="prose">
      <h3>Why a digital edition</h3>
      <p>Paper cards stack opaquely: the upper card hides what lies beneath, and the printed cover can suggest only six stacks. This edition uses the same coordinates and the same frame, but draws every layer with transparency, so any combination can be read at once. Point symbols that share a location — E and F at Mackinac — are drawn as concentric marks instead of being moved apart.</p>
    </section>
    <section class="prose">
      <h3>How to read it</h3>
      <ul>
        <li>Start with a <strong>reading</strong>: the six stacks from the printed cover, each with a question, an observation, an interpretation and its sources.</li>
        <li>Switch <strong>layers</strong> on and off freely. Click or tap the map to see which records apply at a point.</li>
        <li>Lines drawn on the map are documented or schematic boundaries. Hatched edges with no line are where the study frame cuts a larger area.</li>
        <li>Point symbols mark places, not the size of any parcel. Blank space does not mean uninhabited land.</li>
      </ul>
    </section>
    <section class="prose">
      <h3>Print edition</h3>
      <p>The paper atlas: cover with the six stacks, the shared base map, and cards A–F (8 pages, letter landscape).</p>
      <div class="downloads">${DL("print/Whose_Land_Print_Atlas.pdf", "Print atlas", "PDF · 193 KB")}</div>
    </section>
    <section class="prose">
      <h3>This site</h3>
      <p>A static page with no accounts, cookies or tracking. Modern lakes and rivers come from Natural Earth; all historical drawing comes from the project’s own research data, listed under Sources &amp; method.</p>
    </section>`));

  const groups = [
    ["primary", "Primary sources", "Documents and maps from the period. Links open the holding institution’s record.", ["U1", "P1", "P2", "P3", "P4"]],
    ["retro", "Retrospective map", "A later historian’s map, used as an interpretive aid and checked against the 1795 treaty text.", ["P5"]],
    ["modern", "Modern reference data", "Physical geography for orientation only; not a period survey.", ["G1"]],
  ];
  const layerTag = (id) => (id === "base" ? `<span class="lchip">Base map</span>` : lchip(id, "span"));
  const scard = (id) => {
    const s = SRC[id];
    const feat = id === "U1";
    return `
      <article class="scard${feat ? " feat" : ""}" id="src-${id}">
        <span class="sid">${id}</span>
        <div class="body">
          <p class="type">${esc(typeLabel(s.record_type))}${feat ? " · UCSB Library access" : ""}</p>
          <h4>${esc(s.title)}</h4>
          <dl>
            <dt>Author</dt><dd>${esc(s.author)}</dd>
            <dt>Date</dt><dd>${esc(s.date)}</dd>
            <dt>${s.holding ? "Holding" : "Archive"}</dt><dd>${esc(s.holding || s.archive)}</dd>
            ${s.holding && s.archive !== s.holding ? `<dt>Catalogue</dt><dd>${esc(s.archive)}</dd>` : ""}
          </dl>
          <div class="used">${s.layers.map(layerTag).join("")}</div>
          <a class="open" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Open record at ${esc(host(s.url))} ${ICON_EXT}</a>
          ${feat ? `<p class="access"><strong>Access route.</strong> ${esc(s.access_route)}. Reading the manuscript requires a UCSB login; this site reproduces no images or transcriptions from it.</p>` : ""}
          ${id === "P5" ? `<p class="access">Drawn in 1919, not in 1795. Used to check landmark positions; Kent’s own prose is not adopted.</p>` : ""}
        </div>
      </article>`;
  };
  const srcNav = [["primary", "Primary"], ["retro", "Retrospective"], ["modern", "Modern data"], ["method", "Method"], ["limits", "Limits"], ["data", "Data"]];
  $("#sources-nav").append(h(srcNav.map(([id, t]) => `<a href="#sec-${id}" data-jump="${id}">${t}</a>`).join("")));
  $("#sources-nav").addEventListener("click", (e) => { const a = e.target.closest("[data-jump]"); if (!a) return; e.preventDefault(); jump(a.dataset.jump); });
  $("#sources-body").append(h(`
    ${groups.map(([id, t, d, ids]) => `<section id="sec-${id}"><h3>${t}</h3><p class="helper">${d}</p>${ids.map(scard).join("")}</section>`).join("")}
    <section id="sec-method">
      <h3>This project’s reconstruction</h3>
      <p class="helper">The map layers are drawings made for this atlas from the sources above. They are interpretations, not copies of period maps. ${esc(atlas.projection.text)}; extent 93–75°W, 37.5–48.4°N; every layer shares one frame and one transform.</p>
      <p class="helper">Card-by-card decisions from the research record, written for the printed cards; the web layers use the same geometry.</p><div class="mtable">${LAYERS.map((l) => `<div class="mrow"><span class="sid${l.id === "E" ? " e" : ""}" data-c="${l.id}">${l.id}</span><p><strong>${l.year} · ${esc(l.title)}.</strong> ${l.method.decision}</p><p class="ev">Evidence: ${l.method.evidence}</p></div>`).join("")}</div>
      <p class="helper after">${atlas.notes.g1}</p>
    </section>
    <section id="sec-limits" class="prose">
      <h3>Interpretation and limits</h3>
      ${atlas.notes.limits.map((p) => `<p>${p}</p>`).join("")}
    </section>
    <section id="sec-data" class="prose">
      <h3>Map data</h3>
      <p>The historical geometry used on this site, in WGS84 longitude and latitude, and the modern physical reference.</p>
      <div class="downloads">${DL("data/historical_layers.geojson", "historical_layers.geojson", "30 KB")}${DL("data/geographic_basemap.geojson", "geographic_basemap.geojson", "150 KB")}${DL("print/Whose_Land_Print_Atlas.pdf", "Print atlas", "PDF · 193 KB")}</div>
    </section>`));
  paintC($("#sources-body"));
  // The research notes' link text comes from our own data; make every external link open safely.
  document.querySelectorAll('#sources-body a[href^="http"], #insp a[href^="http"]').forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });

  function jump(id) {
    const t = $("#sec-" + id);
    if (t) t.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
  }
  let lastFocus = null;
  function openSheet(name, section) {
    const d = $("#dlg-" + name);
    if (!d || d.open) return;
    lastFocus = document.activeElement;
    d.showModal();
    d.querySelector(".sheet-body").scrollTop = 0;
    if (section) requestAnimationFrame(() => jump(section));
  }
  function closeSheet(d) {
    if (!d.open || d.classList.contains("closing")) return;
    if (reduceMotion.matches) { d.close(); return; }
    d.classList.add("closing");
    d.addEventListener("animationend", function done(e) {
      if (e.target !== d) return;
      d.removeEventListener("animationend", done);
      d.classList.remove("closing");
      d.close();
    });
  }
  document.querySelectorAll("dialog.sheet").forEach((d) => {
    d.addEventListener("cancel", (e) => { e.preventDefault(); closeSheet(d); });
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) closeSheet(d); });
    d.addEventListener("close", () => { if (lastFocus) lastFocus.focus({ preventScroll: true }); });
  });
  document.addEventListener("click", (e) => {
    const o = e.target.closest(".topbar [data-open], .foot [data-open]");
    if (o) openSheet(o.dataset.open, o.dataset.section);
  });

  // ------------------------------------------------------------------ URL state (shareable views)
  let hashLock = false;
  function writeHash() {
    if (hashLock) return;
    let hsh = "";
    const p = state.panel;
    if (state.reading && (p.type === "reading")) hsh = "#/" + state.reading;
    else {
      hsh = "#/layers=" + IDS.filter((id) => state.active.has(id)).join(",");
      if (p.type === "layer") hsh += "&info=" + p.id;
    }
    if (location.hash !== hsh) history_.replaceState(null, "", hsh);
  }
  const history_ = window.history;
  function readHash() {
    const m = location.hash.replace(/^#\/?/, "");
    hashLock = true;
    try {
      if (!m) return openReading(DEFAULT, { userAct: false });
      const combo = COMBOS.find((c) => c.key === decodeURIComponent(m));
      if (combo) return openReading(combo.key, { userAct: false });
      const q = new URLSearchParams(m);
      const ids = (q.get("layers") || "").split(",").filter((x) => IDS.includes(x));
      setLayers(ids);
      const info = q.get("info");
      if (info && IDS.includes(info)) showPanel({ type: "layer", id: info });
      else showPanel(state.reading ? { type: "reading", key: state.reading } : { type: "custom" });
    } finally {
      hashLock = false;
      writeHash();
    }
  }
  window.addEventListener("hashchange", readHash);

  syncFill();
  readHash();
  document.documentElement.classList.add("ready");
})().catch((err) => {
  console.error(err);
  const p = document.createElement("p");
  p.className = "noscript";
  p.textContent = "The map could not be loaded. Please reload the page.";
  document.body.prepend(p);
});
