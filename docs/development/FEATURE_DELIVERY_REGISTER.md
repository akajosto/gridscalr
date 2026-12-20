# GridScalr Feature Delivery Register

Last updated: 2026-12-20

## Purpose and merge policy

This register tracks the feature work required to reach one complete, integrated GridScalr system while development proceeds without a Codespaces workspace.

- The protected working baseline for this programme is `integration/zoom-preserving-rebase-2026-12-16` at baseline commit `69524f5f56b7618ed84e8cd6b203f270f91c56d4`.
- `main` is not a development target. Do not merge to `main`, publish a release, or close PR #2 without the user's explicit approval.
- Feature branches are isolated work areas. Their pull requests must target the integration branch, not `main`.
- No feature is considered complete merely because its files have been edited. Completion requires implementation review, automated regression checks, successful Windows build/package, and evidence recorded below.
- User acceptance testing is deferred until the final integrated Windows build is ready (the user's requested Stage 7 gate).
- The PDF renderer and existing PDF open/measure/save workflow are protected. DXF/SVG support must be introduced through separate drawing-source/rendering adapters. Do not replace or refactor the PDF path as a prerequisite for adding another format.
- Do not silently link or deduct quantities. Measurement-to-BOQ relationships and formula rules remain user-controlled.

## Baseline and existing work

| Work item | Location | Status | Notes |
|---|---|---|---|
| Integration build repair | PR #5; `fix/integration-build-and-dxf-test-2026-12-19` | Draft / formatting repaired; build validation pending | Repairs the scale-ratio argument, missing Markups Scale column width, unused DXF import and invalid compressed-PDF assertion. Prettier has now been run on all five files reported by the gate. No post-format TypeScript or Windows build result is available yet. |
| Persistent count numbering | PR #6; `feature/count-definitions-and-incremental-counter` | Draft / formatting and file-budget repairs applied; full validation pending | Adds per-count-type persistent sequence high-water marks, stable item sequence metadata and numbered Markups labels. Extracts count contracts from src/model/types.ts to satisfy the 700-line module budget. Prettier has been run on the changed files. Parameter definitions and quantity formulas remain outstanding. |
|---|---|---|---|
| Zoom-preserving integration | PR #2; `integration/zoom-preserving-rebase-2026-12-16` | Draft / not approved for main | Keep open. |
| Mixed-drawing ZIP safety inspection | PR #3; `feature/stage1-mixed-drawing-archive-2026-12-16` | Draft / partial | ZIP inspection only; no DXF/raster rendering, import preview, or project persistence integration yet. |
| Page and named calibration / DXF unit handling | Integration baseline | Implemented previously; regression status partial | Existing focused tests were reported passing, but the full repository gate had unrelated failures. |
| Bottom scale selector and Markups Scale column | Integration baseline | Implemented but unverified | Added directly to integration through GitHub file edits. Must be reviewed and tested before it is accepted. |

## Feature work packages

| ID | Feature | Branch | Depends on | Acceptance criteria | Status |
|---|---|---|---|---|---|
| F01 | Count definitions and persistent incremental counters | `feature/count-definitions-and-incremental-counter`; PR #6 | Partial implementation | Per-type sequence allocation and persistent object numbers are implemented in draft. Full parameter editing and object-definition workflow remain outstanding. |
| F02 | Count parameters and instance data | `feature/count-parameters-and-instance-data` | F01 | Definitions have typed parameter schemas and defaults; each instance can override dimensions/attributes; bulk edit supported; object identity and source drawing/page/position persist. |
| F03 | Formula-driven quantities and BOQ linking | `feature/formula-quantity-engine-and-boq-linking` | F01, F02 | Explicit user-defined rules generate one or more dimensionally valid BOQ quantities per source object; quantities retain provenance; edits recalculate; no automatic deduction/linking; manual BOQ adjustments are preserved. |
| F04 | Project multi-drawing tabs | `feature/project-multidrawing-tabs` | Baseline; coordinate with F05/F06 | Multiple drawings open in one project; each drawing owns its pages, calibrations, layers and measurements; switching tabs does not leak state; save/reopen restores the project. |
| F05 | Native DXF model-space renderer | `feature/native-dxf-modelspace-renderer` | Drawing adapter boundary; coordinate with F04 | DXF geometry renders natively with correct units/extents, crisp linework, layers and zoom; unsupported entities are reported; PDF renderer and PDF workflow remain unchanged. |
| F06 | Native SVG renderer | `feature/native-svg-renderer` | Drawing adapter boundary; coordinate with F04 | SVG opens as a native drawing source with viewBox/units, paths, transforms and styles handled safely; zoom/pan and takeoff coordinates are accurate; PDF workflow remains unchanged. |
| F07 | Non-measurement annotation tools | `feature/annotation-tools-nonmeasurement` | Baseline drawing interaction APIs | Arrows, lines, shapes, area highlights and revision clouds are editable annotations, not takeoff measurements; line thickness, pattern, colour and opacity are configurable; export/save/reopen works. |
| F08 | Final integration, regression and Windows package | `feature/final-integration-regression-windows` | F01-F07 and PR #3 | All approved features integrated in dependency order; PDF regression suite, drawing-format tests, project persistence tests and full test/build gates pass; fresh Windows x64 executable/artifact produced and verified. This is the user acceptance gate. |

## Integration sequence

1. Review and validate the existing scale-selector work on the integration baseline.
2. Complete F01, then F02, then F03 (count model before formula engine).
3. Complete F04 and establish project/drawing ownership before joining additional drawing formats.
4. Complete F05 and F06 behind the drawing-source adapter boundary.
5. Complete F07 without treating annotations as measurement entities.
6. Incorporate the ZIP-inspection work from PR #3 only after its full import workflow is complete and independently verified.
7. Run F08. Only after the fresh Windows build and regression evidence are available should user acceptance testing begin.

Feature branches are created from the same baseline checkpoint to prevent one unfinished feature from contaminating another. When a feature is ready, its PR should target the integration branch. If a feature depends on another unfinished feature, integrate the dependency first or explicitly rebase/retarget the dependent PR. Avoid merging multiple unverified branches together.

## Required evidence on every feature PR

- Scope and files/modules changed.
- Data model and migration/persistence impact, if any.
- Tests added and exact commands/results.
- PDF workflow regression evidence.
- Known limitations and unsupported cases.
- Windows build impact.
- Confirmation that no unrelated feature or PDF renderer behaviour was changed.

## CI findings recorded 2026-12-19

- The integration commit `69524f5f56b7618ed84e8cd6b203f270f91c56d4` did not produce a valid Windows executable. Its Windows build reported an unused DXF import, a missing Markups Scale column width, and an incorrect calibration argument type. The focused DXF test also inspected compressed PDF stream bytes as raw text.
- PR #5 addresses those specific issues. Its first CI attempt passed dependency and Rust checks but stopped at `npm run format:check`; therefore the TypeScript build fixes are not yet verified by CI.
- PR #4's documentation-only CI run also stopped at the same repository-wide formatting gate. The five reported files were `src/io/dxfDrawing.ts`, `src/io/dxfEntities.ts`, `src/ui/markups/rowModel.ts`, `src/ui/markups/rows.ts`, and `tests/dxfDrawing.test.ts`.
- No executable should be distributed from the current integration head until the formatting gate, TypeScript build, Windows Rust tests, and Windows executable build all pass.

## CI findings recorded 2026-12-20

- The count feature initially exceeded the src/model/types.ts file budget (704 lines against 700). Count contracts were extracted to src/model/countTypeTypes.ts; the subsequent frontend gate reported the file-budget check passing.
- The repository-wide Prettier gate was addressed with actual Prettier runs in GitHub Actions: five build-repair files on PR #5 and nine count/build files on PR #6. The formatter jobs completed successfully. These formatter runs are not substitutes for the normal test/build workflow.
- PR #6's last full CI run before formatting stopped at npm run format:check; its dependency/advisory, file-budget, module-boundary, cycle, security, action-pin and documentation/site checks passed. Tests and build were skipped after the formatting failure.
- PR #5's last normal CI run also stopped at npm run format:check. The scale/type fixes and DXF regression test have not yet been validated by a fresh TypeScript build or Windows build.
- No fresh Windows executable has been produced from the current integration state. Keep Stage 7 user testing deferred until the Windows build and regression gates complete.

## Current guardrails

- Do not merge PR #2 or PR #3 without explicit approval.
- Do not merge any feature PR to `main`.
- Do not claim tests/builds passed unless a workflow or executable run produced the evidence.
- The integration branch is the assembly line; feature branches are work packages; this register is the source of truth for status and dependencies.
