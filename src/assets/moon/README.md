# Lunar surface maps

`lroc_color_1k.jpg` is the near-side-centred colour/albedo map from NASA Goddard Scientific Visualization Studio's **CGI Moon Kit** (Lunar Reconnaissance Orbiter Camera data).

`lola_elevation_1k.jpg` is the global LOLA digital elevation model preview published by the USGS Astrogeology Science Center from Lunar Reconnaissance Orbiter laser-altimeter data.

The compact 1024×512 JPEG versions are intentional: at the Moon's physical 0.533° apparent diameter they exceed the display sampling rate, while keeping download, decode, and GPU memory costs small. The shader samples the colour map directly and derives a relief normal from the elevation map only for fragments inside the lunar disc.

Sources:

- https://svs.gsfc.nasa.gov/4720
- https://astrogeology.usgs.gov/search/map/moon_lro_lola_dem_118m

NASA and USGS source data are public-domain works of the United States government. Attribution is retained here for provenance.
