# Third-party notices

## T3 Code settings presentation and dark palette

The native `components/SettingsGroup.tsx` adapts T3 Code's SettingsGroup; its only functional adapter replaces `cn` with native class joining. The pure-black theme and settings navigation/control presentation adapt the standard dark canvas and semantic color roles. Existing Pi/Codex state, routing, authentication and settings persistence are not copied or replaced.

Upstream: https://github.com/pingdotgg/t3code, tag `v0.1.7`, commit `322f6544dfad0a3c8a0c8cbecf2c7f7874b14268`.

Sources: `apps/web/src/components/settings/SettingsGroup.tsx`, `SettingsSidebarNav.tsx`, `apps/web/src/components/ui/button.tsx`, `apps/web/src/index.css`, and `packages/shared/src/themePalettes.ts`. Exact provenance, role mappings and adapters: `docs/T3_SOURCE_REUSE.md`.

MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Open WebUI menu transition

The native dropdown and popover motion in `app/globals.css` adapts the `flyAndScale` transition from Open WebUI v0.6.5. It uses the same 8px upward travel, 0.95 starting scale, opacity fade, 200ms duration, and cubic-out easing.

Sources:

- [`Dropdown.svelte`](https://github.com/open-webui/open-webui/blob/v0.6.5/src/lib/components/common/Dropdown.svelte)
- [`transitions/index.ts`](https://github.com/open-webui/open-webui/blob/v0.6.5/src/lib/utils/transitions/index.ts)

Copyright (c) 2023-2025 Timothy Jaeryang Baek
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Codex Mobile Bridge

Optional headless connector adapted from try2love/codex-mobile-bridge (MIT). Original copyright and license are preserved in connectors/codex-bridge/LICENSE.codex-mobile-bridge. Source provenance and modifications: connectors/codex-bridge/SOURCE.md.
