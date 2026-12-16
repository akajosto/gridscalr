# Next product phase: mixed drawings, regional calibration and CAD geometry

This plan extends the existing GridScalr-derived application while preserving the current integration branch's deliberate navigation behaviour. It is a development plan, not a claim that the features below are already implemented.

## Non-regression contract

- Plain mouse wheel zoom remains the default wheel action.
- Wheel zoom remains anchored to the pointer; wheel-down reverses wheel-up without cumulative drift.
- Pan, touchpad pinch, page navigation, raster/tile rendering and calibration remain stable.
- A zoom or pan operation must never mutate drawing geometry, measurement values, calibration data or project history.
- Existing .gridscalr projects and schema 29 files remain readable.
- Upstream changes are reviewed and tested on an isolated sync branch before they enter the integration branch. Never merge upstream directly into the user's working branch or production branch without regression gates.

## Feature A — ZIP batch import of mixed drawings

Accept a user-selected ZIP archive containing any mixture of PDF, TIF/TIFF, DXF, PNG and JPEG drawings. Ignore directory entries and unsupported files with a clear import report. Preserve archive-relative paths and original filenames for display and provenance.

Import flow:
1. Inspect the archive without modifying the open project.
2. Validate archive size, entry count, expanded size, compression ratio, path traversal, duplicate names and supported file signatures. Do not trust extensions alone.
3. Present a manifest grouped by file, with type, size, page count (where available), preview/status and selection controls.
4. Allow selective import and explicit destination/order. PDF/TIF multipage files retain page selection.
5. Import supported drawings transactionally: if a selected file fails, report it and allow the user to continue or cancel; never leave a half-mutated project.
6. Keep source references/provenance and support managed copies where appropriate. ZIP extraction must not write outside the project-managed directory.
7. DXF and raster sources are drawing documents, not PDF pages disguised as PDFs. Their renderer/document model must preserve source coordinate systems and units.

Initial support matrix:
- PDF: existing PDF import and page picker.
- TIF/TIFF: existing conversion pipeline.
- PNG/JPEG: add as drawing-page sources with intrinsic pixel dimensions and explicit calibration; do not treat as markup images.
- DXF: add through the CAD geometry pipeline described below.

## Feature B — multiple calibrations on one page

Replace the single page-wide calibration assumption with a backward-compatible calibration collection. A page may contain multiple named calibration regions, each with a stable ID, name, unit, calibration method, source geometry/region and independent scale/lock state.

Interaction:
1. User creates one or more calibrations on a page and can name/select the active calibration.
2. A measurement captures the calibration ID and immutable scale snapshot at creation time.
3. Editing or deleting a calibration must not silently change existing quantities. Any recalculation must be explicit, previewed and undoable.
4. Measurements outside a defined calibration region use an explicit page default or prompt; never silently choose an arbitrary scale.
5. Overlapping regions require deterministic priority or user selection; show the active calibration visually.
6. Existing schema 29 page calibration migrates to a single default calibration without changing existing measurement snapshots.
7. Add migration, import/export, undo/redo, copy-page and duplicate-page tests.

The existing per-item scale snapshot is a useful compatibility foundation. Do not replace it with a live lookup that would make old measurements drift when calibrations change.

## Feature C — DXF drawing support and object snapping

Build a source-neutral geometry interface so PDF vector paths and DXF entities can expose geometry to the same selection and snap engine.

DXF first slice:
- file validation and version detection;
- model-space entities: LINE, LWPOLYLINE/POLYLINE, ARC, CIRCLE, ELLIPSE, SPLINE and POINT;
- block INSERT expansion with transforms, with cycle/depth limits;
- layer names, visibility, colours and units;
- extents and coordinate transforms;
- explicit warnings for unsupported entities, xrefs, proxy objects and paper-space-only content.

Object snaps:
- endpoint, midpoint, centre, intersection, nearest, perpendicular and extension;
- snap tolerance expressed in screen pixels but resolved in drawing coordinates;
- candidate ranking by distance and stable tie-breaking;
- visible snap marker and optional snap-mode toggles;
- snap engine shared by measurement and supported annotation tools;
- hidden/locked layer rules respected;
- no snap result may alter source geometry.

Do not claim full AutoCAD compatibility. Maintain a DXF fixture corpus covering units, blocks, transforms, arcs, polylines, layers, large coordinates and malformed input.

## Feature D — controlled upstream update path

Keep the fork connected to MajorJohnDoe/gridscalr:
1. Track upstream main and tagged releases.
2. Fetch updates into a dedicated upstream-sync branch.
3. Review upstream commits and changed files against our product-specific changes.
4. Merge or cherry-pick only after the zoom/navigation, import, calibration, geometry and project-file gates pass.
5. Preserve upstream copyright and MIT licence notices and third-party notices.
6. Never auto-merge upstream into the integration or production branch. Open a reviewable PR and keep the current working baseline recoverable.

## Delivery order

1. Finish and record the current zoom-preserving integration test gate.
2. Establish the upstream-sync workflow and branch protection/rollback procedure.
3. Implement ZIP archive inspection, validation and mixed-file manifest (without yet enabling unsupported formats).
4. Add raster drawing-page source support.
5. Introduce the multi-calibration schema migration and backward-compatible single-calibration behaviour.
6. Add DXF parsing/rendering and shared geometry primitives.
7. Add the snap engine and integrate it with measurement tools.
8. Expand ZIP import to DXF/raster sources and finish end-to-end tests.

## Definition of done

Each slice requires automated unit tests, malformed-input/security tests where applicable, browser interaction regression, project save/reopen tests, Windows debug build, and a manual Windows acceptance pass. The wheel-zoom regression is a mandatory gate for every UI/canvas change.