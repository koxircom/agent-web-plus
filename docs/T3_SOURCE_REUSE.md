# T3 Code presentation reuse

Pinned reference: [T3 Code v0.1.7](https://github.com/pingdotgg/t3code/tree/322f6544dfad0a3c8a0c8cbecf2c7f7874b14268), commit `322f6544dfad0a3c8a0c8cbecf2c7f7874b14268`. MIT, Copyright (c) 2026 T3 Tools Inc. The complete license is retained in `THIRD_PARTY_NOTICES.md` and must ship in source and binary packages.

## Reused implementations

- `components/SettingsGroup.tsx` adapts `apps/web/src/components/settings/SettingsGroup.tsx`: same grouped/plain variants, optional child dividers, semantics and Tailwind classes. The adapter removes the upstream `cn` import and joins this component's disjoint class strings natively; no class-merging library is added. The native General pane uses this component with `divided={false}` because existing native settings rows remain the only divider owner.
- `app/globals.css` maps T3's standard black canvas and dark semantic roles into existing native tokens. Standard canvas and sidebar are `#000000` from `apps/web/src/index.css`. Raised/code surface `#111111`, hover `#131313`, selected `#111111`, border `#191919`, text `#f5f5f5`, sidebar foreground `#f1f3f7`, secondary labels `#a3a3a3`, dim text `#818181`, focus/action `#346bf1`, action hover `#3061d9`, and message surface `#141414` come from `T3_CODE_DARK_THEME_COLORS` in `packages/shared/src/themePalettes.ts`. The standard CSS canvas overrides that base palette's `#0a0a0a`, matching upstream's standard appearance rather than claiming the base custom palette is itself pure black.
- `app/settings.css` adapts the quiet surface-based selected navigation, grouped rounded cards, limited color/background transitions, neutral bordered secondary controls and focus presentation from `SettingsSidebarNav.tsx`, `SettingsGroup.tsx` and `ui/button.tsx`. Existing native control dimensions, event handlers, tab/cache ownership and layout preferences remain authoritative. The old accent rail and its collapsed rule are deleted, not visually covered.
- Theme previews consume existing scoped CSS variables through the same `data-theme` selectors; there is no second palette table or theme store.

## Deliberately not copied

The complete T3 theme editor and settings router depend on its contracts, Effect/Atom state, route graph and permission/authentication systems. Copying these would create competing owners and introduce unnecessary dependencies. `useTheme`, `pi-theme`, native initial paint, language preferences, Pi/Codex engine control, models, trust and all business settings remain the existing native implementation. Existing theme choices are preserved; pure black is an explicit opt-in, not a silent preference migration.

No T3 logos, product identity, accounts, credentials, telemetry or external publishing configuration is imported. No dependency upgrade is needed.

## Verification boundaries

This candidate inherits the accepted 1.5.3 source, but does not alter its frozen artifact. The accepted file-activation and native session-menu source hashes are recorded separately and must remain unchanged. Source/unit results, isolated actual-browser evidence and actual production acceptance must be reported separately. Never claim a source change or candidate screenshot proves production deployment.
