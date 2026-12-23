# Changelog

All notable changes to KineCard are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/); versions follow
[SemVer](https://semver.org/).

## [0.8.0] - 2026-12-24

Fix-driven minor release — six correctness and contract defects from
shipped-source review. No new features; the deterministic HTML/CSS → 9:16
render pipeline is unchanged.

### Fixed
- Editing `platform` in a project's `card.yaml` now takes effect on
  `kinecard render <dir>`. Project mode read its render config straight from
  `render.json`, so changing `platform: douyin` to `bilibili` kept the douyin
  safe zone and 60s duration cap while the command printed success. The
  effective preset now comes from `card.yaml` (taking that platform's canvas,
  safe zone and max duration) while preserving `render.json`'s fps and timing;
  when `card.yaml` and `render.json` already agree, `render.json`'s explicit
  size/safeZone/timing stay exactly as written. `--preset` and `--fps` remain
  per-render overrides and never rewrite `render.json` on disk. (`src/schema.ts`,
  `src/render.ts`)
- `kinecard check` lints and style-locks projects with that same effective
  platform. Its project branch trusted `render.json`'s stored preset, so a
  project whose `card.yaml` had moved to bilibili was still linted against
  douyin's safe zone and 60s cap, and the platform style lock compared the
  stale preset. Per-card safe-zone/duration lint, the duration cap and the
  platform style-lock comparison now all use the platform derived from
  `card.yaml`. (`src/check.ts`)
- A bare `card.yaml` input to `kinecard check` now lints with the renderer's
  default `minimal` template calibration — its designed timing plus font ratios
  and line-chrome subtraction. Before, check passed a 15-CJK douyin line clean
  while a plain `render` warned `line 1 overflows the safe zone by ~3%`.
  (`src/check.ts`)
- `writeProject` writes `card.yaml` last and removes files created by a failed
  attempt. A blocking entry (for example a directory at `render.json` or a
  read-only `template/`) used to leave `card.yaml` published while later files
  were missing — a half-project the overwrite guard then refused to repair.
  A failed write now leaves `isProjectDir(dir)` false so a retry after removing
  the blocker completes. (`src/project.ts`)
- `encode` writes to a unique temporary sibling (`.out.mp4.<pid>-<uuid>.tmp.mp4`)
  and atomically renames it over the target only after ffmpeg exits 0; the temp
  file is removed on failure. A failed or interrupted re-render can no longer
  truncate the previous valid `out.mp4` (ffmpeg used to open and truncate the
  final path directly). (`src/encode.ts`)
- The style lock normalizes palette equivalence before comparing: an absent
  palette and `palette: {}` match, and equivalent hex spellings (`#fff`,
  `#FFFFFF`) match. A genuinely different colour still fails and names the
  deviating input. (`src/check.ts`)
- Missing or unloadable bundled CJK font weights are warned individually
  instead of degrading silently. With Regular present and Bold absent (or
  corrupt), `kinecard render` now prints a `⚠` warning naming the `400`/`700`
  weight and file; both weights present stays warning-free, and both absent
  still emits the whole-set warning alongside the per-weight lines. (`src/frames.ts`)

[0.8.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.8.0

## [0.7.0] - 2026-11-20

Fix-driven minor release — four defects from shipped-source review of v0.6.0,
plus honest reporting for the style-lock verdict. No new features; the
deterministic HTML/CSS → 9:16 render pipeline is unchanged.

### Fixed
- The style lock compares style, not the machine. `writeProject` rewrites each
  project's bundled-font `url(...)` to an absolute `file://` path at the CLI's
  install location (the v0.3.0 WYSIWYG fix), and `check` compared
  `template/style.css` byte-for-byte — so two projects scaffolded from the same
  template on different machines (a teammate's card, a moved checkout) failed
  the lock with "the set does not share one template". The bundled-font URL is
  now canonicalized before the comparison, keeping the file name so a
  genuinely different font still differs; every other rule still compares
  byte-exact. (`src/check.ts`, `src/project.ts`)
- A leading `card.yaml` can no longer disable the project-vs-project
  comparison. `checkSet` gated timing + template-source comparison on
  `ref.projectDir && c.projectDir` with the reference being the first input, so
  `kinecard check intro.yaml card-a/ card-b/` compared nothing and printed
  PASS / exited 0 even when the two projects used different templates and
  pacing (reproduced; the same two projects without the bare card failed
  correctly). The template reference is now the first *project* input,
  independent of argument order; platform and palette keep the first input as
  their reference. (`src/check.ts`)
- Writing a project over an existing project is refused instead of silently
  destroying edits. Re-running the README's
  `kinecard render examples/card.yaml --project my-card/` (or `init` twice)
  rewrote `card.yaml`/`render.json`/`template/`, discarding the edits the
  card.yaml header invites (reproduced through the CLI, exit 0). `writeProject`
  now refuses an existing KineCard project with an actionable message;
  re-render it with `kinecard render <dir>` or pick a new directory. Fresh and
  non-project directories behave as before. (`src/project.ts`)
- A misspelled key in `card.yaml`/`render.json` is an error instead of a silent
  default. The schemas are strict now: `platfrom: bilibili`, `accentt:`, or
  `perlineMs:` used to be stripped, so the render silently used douyin, the
  palette accent, or 1300ms per line (reproduced). Validation now fails through
  the existing readable error path and names the key. (`src/schema.ts`)

### Added
- `kinecard check` reports what its verdict measured: the CLI summary names the
  compared fields and the project count, and explicitly says timing/template
  were not compared when fewer than two project inputs are given, so a PASS on
  a single card is not read as a template comparison. `checkSet()` exposes the
  same as `scope: {cards, projects, templateCompared}`. Exit codes and the
  consistency verdict are unchanged. (`src/check.ts`, `src/cli.ts`)

[0.7.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.7.0

## [0.6.0] - 2026-10-17

Fix-driven minor release — three defects from shipped-source review. No new
features; the deterministic HTML/CSS → 9:16 render pipeline is unchanged.

### Fixed
- Spotlight's declared linter calibration now matches its real geometry:
  `subtitle=4` (style.css renders `.kc-sub` at 4vw, not the declared 4.2) and
  `line-chrome 4.5` (`.kc-line` reserves padding-left 4.5vw; the accent bar is
  `position: absolute` at left:0 and consumes no flow width — the old 2.9 was
  minimal's in-flow-bar number, not spotlight's). Before the fix the linter
  overestimated spotlight subtitle width by 5% and lent 1.6vw ≈ 17px of the
  safe width to body text that the template does not render into, so
  boundary-length lines passed lint and then wrapped — the false-negative
  class the v0.5.0 line-chrome fix closed for mono/minimal but measured wrong
  for spotlight. A new calibration test parses each template's style.css and
  fails when a pragma drifts from the CSS, so the two surfaces cannot drift
  apart again. (`templates/spotlight/template.js`,
  `tests/template-calibration.test.ts`)
- `--fps` is validated in the CLI parser (integer 1–60, the same bounds
  render.json enforces): `--fps abc` now exits non-zero with a readable
  commander error before any render work, in card AND project mode, instead
  of a raw ZodError dump (card mode) or a silent swallow that rendered at the
  project's own fps with exit 0 (project mode, reproduced); `--fps -5` no
  longer reaches the frame engine. (`src/cli.ts`, `tests/cli-fps.test.ts`)
- `gallery.html` references its videos relatively (`./<template>.mp4`)
  instead of embedding the invoking user's absolute local paths, so the
  generated index stays shareable and keeps working when the gallery
  directory is moved. (`src/gallery.ts`, `tests/gallery.test.ts`)

[0.6.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.6.0

## [0.5.0] - 2026-09-13

Minor release — four fixes from shipped-source review, plus the m3 remainder
shipped as two new commands: the multi-card style-lock check and the auto
sample gallery.

### Fixed
- The safe-zone linter now subtracts each template's body-line chrome (mono's
  line number + caret ≈ 11.8vw, minimal/spotlight's accent bar ≈ 2.9vw,
  declared via a new `kinecard:line-chrome` template pragma) from the usable
  body width. Before the fix the linter lent that width to text, so
  boundary-length lines passed lint silently and then wrapped to two rows in
  the real render (measured on the actual templates: mono with the exact
  16-CJK text the old tests called "fits" wrapped, with the row overflowing
  its 950px client width) — a false negative, the mirror of the v0.3.0
  false-positive calibration fix. The lint boundary now matches the measured
  wrap boundary for all three templates. (`src/render.ts`, `src/templates.ts`,
  `templates/*/template.js`)
- `kinecard render <project>/ --fps N` / `--preset P` are now honored on
  project re-render instead of being silently swallowed (reproduced: a
  fps-30 project rendered with `--fps 5` produced 126 frames instead of 21,
  with no warning). Like `-o`, the flags override the project's `render.json`
  for that render only — the file on disk is untouched, so editing
  `render.json` remains the way to change the project permanently.
  (`src/render.ts`)
- The npm package now ships `VERSION`, so an installed package reports the
  real version instead of the silent `kinecard --version` → 0.0.0 fallback
  (verified via `npm pack --dry-run`: the v0.4.0 tarball had no VERSION
  entry, and the release workflow packs that tarball on every tag). A guard
  test keeps the packaged surface in sync with the CLI's runtime reads.
  (`package.json`, `tests/packaging.test.ts`)
- The READMEs now name the actual license — Apache-2.0, matching the LICENSE
  instrument, package.json and the site footer — instead of an unlabeled
  link. No re-licensing: the Apache-2.0 LICENSE file is unchanged.
  (`README.md`, `README.en.md`)

### Added
- `kinecard check <input>...` — the multi-card style-lock check: lints every
  card with the same safe-zone/duration linter the renderer uses (threading
  each project template's calibration), then compares platform, palette, and
  — between projects — timing and byte-identical template sources, naming
  exactly which input deviates. Exits non-zero when the set is inconsistent,
  so it can gate a CI or pre-publish step. Inputs may be card.yaml files,
  project directories, or a set directory (expanded to its project children).
  (`src/check.ts`)
- `kinecard gallery <card.yaml> [-o dir]` — renders the same card with every
  built-in template into `<dir>/<template>.mp4` plus a `gallery.html` index
  embedding each clip: one command turns a piece of copy into the full
  side-by-side template showcase. Reuses the normal render pipeline per
  template. (`src/gallery.ts`)

[0.5.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.5.0

## [0.4.0] - 2026-08-31

Fix-driven minor release — two WYSIWYG / render-determinism defects that the
v0.3.0 fix-driven minor closed for the card-mode path but missed in its two
sibling paths. No new features; the deterministic HTML/CSS → 9:16 render
pipeline is unchanged.

### Fixed
- `kinecard init <dir> -t <name>` now threads the template's designed timing
  into the scaffolded project's `render.json`, so a scaffolded mono project
  carries mono's 1300/1600/900/1300 pacing instead of the `TimingSchema`
  defaults (1400/1300/600/1200). Before the fix the scaffolded
  `template/template.js` ran at mono's pacing in the standalone browser preview
  while a `kinecard render <project>/` re-render read the default-timed
  `render.json` and ran at a different pace — a WYSIWYG break, the same defect
  class the v0.3.0 card-mode `render()` fix closed. `--preset` and an explicit
  `render.json` timing still override. (`src/cli.ts`)
- The project re-render path now threads the project's own template font-size
  ratios into the safe-zone linter. Before the fix a mono project re-render
  (`kinecard render my-mono/`) left the linter on the minimal/spotlight ratios
  (8.6/5.8/4.2) and emitted false-positive `overflows the safe zone` warnings
  for boundary-length CJK text that mono's 7.6/5.2/3.8 ratios actually fit —
  the same defect class the v0.3.0 card-mode linter fix closed. A custom
  template without the `kinecard:font-ratios` pragma still falls back to the
  baked defaults. (`src/render.ts`)

[0.4.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.4.0

## [0.3.0] - 2026-08-23

Fix-driven minor release — three WYSIWYG / render-determinism defects grounded
in the shipped v0.2.0 source. No new features; the deterministic HTML/CSS → 9:16
render pipeline is unchanged.

### Fixed
- The renderer now honors each template's designed timing (mono
  1300/1600/900/1300, spotlight 1400/1500/640/1200) instead of silently
  applying `TimingSchema` defaults to every template, so card-mode `render.json`
  and the rendered MP4 carry the template's intended pacing and match the
  `template.html` preview. `--fps`/`--preset` and an explicit `render.json`
  timing still override. (`src/render.ts`, `src/schema.ts`, `src/templates.ts`)
- The safe-zone linter's font-size ratios are now template-aware: `-t mono`
  uses 7.6/5.2/3.8vw (matching `templates/mono/style.css`) instead of the
  minimal/spotlight 8.6/5.8/4.2vw, so boundary-length mono text no longer raises
  false-positive "overflows the safe zone" warnings for text that actually fits;
  minimal/spotlight ratios and lint behavior are unchanged. (`src/render.ts`,
  `src/templates.ts`)
- `writeProject` rewrites the bundled-font `url(...)` in the copied `style.css`
  to an absolute `file://` path to the bundled woff2 (the same face the renderer
  injects), so opening a project's `template.html` loads KineCJK instead of
  404-ing on the relative `../../assets/fonts` path and falling back to host
  system CJK fonts — the editable project preview now matches the rendered MP4.
  (`src/project.ts`)

[0.3.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.3.0

## [0.2.0] - 2026-08-03

Fix-driven minor release — four correctness defects found by reviewing the
shipped v0.1.0 source. No new features; the deterministic HTML/CSS → 9:16
render pipeline is unchanged.

### Fixed
- `lintCard` now also lints the optional `subtitle` line for 字幕安全区
  overflow (it previously only checked `title` and `lines[]`), so a long
  subtitle no longer clips silently. (`src/render.ts`)
- `render({input: <dir>})` for a non-project directory now throws a clear
  `not a card.yaml or a KineCard project` error instead of an opaque Node
  EISDIR. (`src/render.ts`)
- `loadCard` / `loadRenderConfig` wrap YAML / JSON parse failures with the
  same `invalid <source> <path>: <msg>` context as zod errors, instead of a
  bare parser traceback. (`src/schema.ts`)
- When the bundled CJK webfont is missing, `captureFrames` now emits a
  warning (`bundled CJK webfont not found — renders may differ across
  machines`) instead of silently degrading to host system fonts and breaking
  the byte-identical offline determinism guarantee. (`src/frames.ts`)

[0.2.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.2.0

## [0.1.0] - 2026-07-13

First public release — a deterministic HTML/CSS → 9:16 vertical kinetic
knowledge-card renderer, faceless, no voiceover.

### Added
- `kinecard render <card.yaml|project>` — render a card to a 1080×1920 H.264 MP4
  (`-t <template>`, `-o <out.mp4>`, `--project <dir>`, `--preset`, `--fps`).
- Deterministic frame engine: each template exposes a pure
  `window.KineCard.seek(tMs)`; the same input renders **byte-identical** output.
- Bundled static ffmpeg (`@ffmpeg-installer/ffmpeg`) — no system install needed.
- Bundled CJK webfont (Noto Sans SC subset, OFL) — 中文 renders offline with zero
  network, independent of host fonts.
- `--project` writes an editable HTML/CSS source project (`card.yaml` +
  `render.json` + `template/`); `kinecard render <dir>` re-renders a single card.
- Platform presets (`douyin` / `shipinhao` / `bilibili`) with 9:16 canvas, fps,
  max-duration, and 字幕安全区; a linter that **warns** (never blocks) on
  safe-zone overflow or over-length duration.
- Three built-in templates: `minimal` (centered fade-up), `spotlight` (dark
  spotlight highlight), `mono` (monospace typewriter with a time-driven caret).
- `kinecard init <dir>` scaffolds a starter project; `kinecard list` prints the
  template gallery.
- Test suite (schema / linter / frame timeline / encode args / project I/O /
  templates / end-to-end render + determinism).

[0.1.0]: https://github.com/SuperMarioYL/kinecard/releases/tag/v0.1.0
