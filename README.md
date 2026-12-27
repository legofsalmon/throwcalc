# Throw Calc

An interactive 3D projector throw calculator that runs in the browser. Built for
planning stage layouts, live music shows and AV installations: place projectors,
screens and set pieces, and see exactly where each image lands, what gets in the
way, and how bright it will be.

## What it does

- **Throw maths** – image size, throw distance and throw ratio, with zoom range
  and vertical / horizontal lens shift.
- **3D beam** – the real light volume from each lens, a test pattern where it
  lands, and red shadows where something blocks it.
- **Checks** – shadows from set pieces and people, spill past the screen,
  keystone when the projector is not square, lens out of zoom or shift range,
  and glare when a beam hits a person.
- **Brightness** – lux, nits and foot-lamberts on the screen, including screen
  gain and stacked or overlapping projectors.
- **Edge blends** – overlap width between projectors sharing a screen.
- **Measurements** – press + Measure (M) and click two points to leave a dimension on the model. Clicks snap to corners, screen centres, lenses and other measurements. Measurements show in every view, follow the unit setting, and are saved with the layout, share link and report.
- **Multi-select, groups, copy and paste** – Shift-click (or Ctrl/Cmd-click) items in the 3D view or the list to select several, then move or rotate them as one. Ctrl+G groups them so one click picks the lot, Ctrl+Shift+G ungroups. Ctrl+C, Ctrl+X, Ctrl+V and Ctrl+D copy, cut, paste and duplicate, and paste works across browser tabs. Right-click (or long-press) an item in the list or the 3D view for the same commands.
- **Your own picture on a projector** – in the projector panel choose an image or a video to project instead of the test pattern, fitted or cropped to the raster. Images are saved with the layout (not in share links). Video plays for the session only.
- **Import a venue** – + Set › Import venue, 3D model or splat. Choose the DWG or DXF plan the venue sends and stand its layers up as walls or platforms at a height you set, scale it by its overall width or by two points a known distance apart, and see where the building blocks a beam. Walls are solid and thin out only where they stand in the way of the view; **Look inside** cuts the building from above, the front or the right, which changes only what you see. Venue files (.venue.json) saved here open in Pixel Map Maker, and the other way round. Save as MVR puts its walls and platforms, where they stand, into Light and other software that reads MVR. A DWG is read on your device, from AutoCAD’s 1994 format on; 3D solids in it are counted but not drawn, so export a GLB for those.
- **Venue from a library** – + Set › Venue from a library. Paste a private link from Session Hire once, then choose a venue and its 3D plan is brought in. The link is kept in your browser, never in a layout. If the link may save corrections, **Save corrections to the library** puts the size and layers you set right there for everyone.
- **Import a 3D model or scan** – + Set › Import 3D model or splat. Meshes (.glb, .obj, .ply, .stl) of a room, set piece or person take part in the light maths: beams land on them and are blocked by them. Set the size by typing a scale or height, or by clicking two points a known distance apart. Gaussian splats (.ply, .splat, .ksplat, .spz) are shown as a backdrop only, since they have no surfaces for a beam to hit. Imported files are saved in the browser and inside saved layout files, but not in share links. Draco-compressed .glb files are not supported.
- **Ambient light** – with nothing selected, set the ambient light level (typical presets from blackout to direct sun, or your own lux reading) and add stage wash or lamp spill per screen. Each screen then shows its black level, contrast ratio and a verdict against the AVIXA contrast guidance (7:1 passive, 15:1 basic, 50:1 analytical, 80:1 video), the layout check warns when an image washes out, and the 3D view dims or brightens and veils the picture to match. Contrast ignores the projector's own black level, which only matters in a near-dark room.
- **Share links** – Share link stores the layout on the server and copies a short link (`…/s/abc12345`). Offline, or when hosted without the `api/share.js` function and a Vercel Blob store, it falls back to a compressed link that carries the whole layout in the address.
- **Rotation** – in Rotate mode, drag the green (pan), red (tilt) or blue (roll) ring; each ring changes exactly one angle, snaps to 1° (15° with Shift) and shows the angle as you drag. Or use the sliders, quarter-turn and Level buttons, or "Aim at a point" and click where the projector should point.
- **Fit tools** – "Fit with zoom + shift" (projector stays put) and "Move
  projector to fit" (lens settings stay put).
- **Stage and lighting plots** – upload an image or PDF, calibrate its scale by
  clicking two points a known distance apart, and build on top of it.
- **Projector library** – real projectors and lenses with figures taken from
  manufacturer spec sheets, plus generic lens classes and fully custom values.
- **Views** – 3D, plan, front and side elevations, and "see what they see"
  from any person in the scene.
- **Save and share** – autosave, layout files, share links, PNG pictures and a
  plain-text report. Metres or feet. Undo and redo.
- **Works offline** once it has been opened, and on phones and tablets. Each new version is downloaded whole in the background and a "new version ready" notice offers to switch to it.

## Run it

```bash
npm install
npm run dev      # develop at http://localhost:5173
npm test         # unit tests for the maths
npm run build    # static site in dist/, host it anywhere
```

## Conventions

- Lengths are metres internally. X is across the stage (positive to the
  audience's right), Y is height, Z is depth (positive towards the audience).
- **Throw ratio** = throw distance ÷ image width, measured from the lens along
  the lens axis.
- **Lens shift** is a percentage of the *full* image height or width. +50 %
  vertical puts the bottom edge of the image level with the lens. Epson and
  Panasonic publish shift this way. Barco counts the same move as 100 %, so
  Barco figures are halved in the library.
- A projector's position is its lens. A screen's position is the centre of its
  bottom edge.

## Accuracy

The geometry is exact and covered by unit tests (`tests/`), including checks
against closed-form results: similar triangles for shadows, the
cos(θ−α)/cos(θ+α) keystone ratio, and conservation of light on tilted surfaces.

Things the app cannot know:

- Manufacturers quote throw ratios with a tolerance, typically ±3–5 %. Confirm
  critical distances with the manufacturer's own calculator before rigging.
- Brightness figures assume the rated lumens spread evenly over the image and
  ignore ambient light, lens light loss at the ends of the zoom range, and
  ageing of the light source.
- Area percentages (coverage, shadow, spill) are sampled and good to about 1 %.

## Projector library

`src/data/library.ts` holds the real models. Every entry names its source, and
figures that could not be confirmed against a manufacturer document are left
out rather than estimated. To add a model, copy an entry and fill it in from
the spec sheet.

## Code map

- `src/core/` – pure maths with no rendering dependency: optics, ray
  intersection, beam analysis, fit tools, save format.
- `src/view/viewport.ts` – the Three.js scene.
- `src/venue/` – reads and draws venues. Copied from Pixel Map Maker, which has
  the copy to change; a test fails if this one is edited.
- `src/ui/` – panels, file handling, plot import.
- `src/data/library.ts` – projector and lens data.
