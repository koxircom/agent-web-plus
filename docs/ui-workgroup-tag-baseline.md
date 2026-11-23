# Session sidebar tag placement contract

Reference: owner-provided screenshot reviewed on 2026-11-15.
The existing task tag sits beneath the session title and metadata. Workgroup role tags must use that same row and pill component, never consume title-right space.

- Render verified master/worker identity first, once, in the existing tag row.
- A cold, disabled or stale optional browser tag cache cannot remove or relocate the verified identity.
- Use the same effective tag projection for rendering, virtual row height, nested workers, section headers and early boot layout.
- Preserve normal tags, title truncation, collapse arrow, nested indentation and keyboard controls.
- Shared Pi/Codex UI follows the same layout contract.
- Before future layout changes: compare reference and current component first, then run the three-width regression and inspect screenshots. A green logic test alone is not visual acceptance.
- tests/workgroup-tag-placement-owner.pw.mjs covers synthetic Pi/Codex, cache states, 390/768/1280 viewports with real React + production CSS + extracted actual layout owner.
- This fixture is not a full production page or physical-phone test. Verify built production assets after release separately.
