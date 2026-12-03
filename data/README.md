# Whose Land? — reusable digital map data

The canonical historical geometry is `historical_layers.geojson` in EPSG:4326. A–D contain **solid study-region polygons** and distinct source-based or schematic boundary LineStrings. E and F are documented **points only**; no exact treaty parcel polygons or Indigenous nation boundaries are inferred. The vectors contain **no paper support beams, cut paths, or physical masks**.

`geographic_basemap.geojson` contains modern Natural Earth lake and river vectors as a navigational reference. `projection.json` records the exact printed transform and crop. `historical_A.svg` through `historical_F.svg` and `geographic_base.svg` are directly reusable projected drawings. `layers.json`, `sources.json`, and `combinations.json` preserve interpretation and attribution. `Research_Notes.md` adds detailed source reasoning.

**Uncertainty:** The A polygon is a southern schematic portion; its north cutoff is not a 1763 border. B omits an uncertain northwestern connection and its lake midline is approximate. C shows a central corridor excerpt of a conditional plan. D joins treaty landmarks with approximate bends. All features are clipped to the atlas’s study extent, not complete historical territories. Empty space does not mean uninhabited land. Use the GeoJSON properties and research notes in any digital display.

The data were exported from the same historical coordinates as the final paper atlas. Physical print structures were deliberately excluded.
