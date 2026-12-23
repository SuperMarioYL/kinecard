/*
 * v0.8.0 m1 regressions — project re-render and `kinecard check` derive the
 * effective platform preset from card.yaml (the documented platform owner)
 * instead of trusting a stale render.json preset. Before the fix, editing
 * card.yaml `platform: douyin` -> `bilibili` during project mode left render.json's
 * douyin safeZone and 60s duration cap in force, and check linted with them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import {
  CardSchema,
  PLATFORM_PRESETS,
  loadCard,
  loadRenderConfig,
  resolveRenderConfig,
  type Platform,
} from "../src/schema";
import { resolveBuiltin } from "../src/templates";
import {
  writeProject,
  isProjectDir,
  CARD_FILE,
  RENDER_FILE,
  TEMPLATE_DIR,
} from "../src/project";
import { checkSet } from "../src/check";
import { lintCard, render } from "../src/render";
import {
  BUNDLED_FONT_FILES,
  bundledFontWarnings,
  captureFrames,
  readBundledFontFaces,
} from "../src/frames";
import { encode } from "../src/encode";

/** 15 CJK ideographs: fits bilibili's calibration, overflows douyin's (~3%). */
const FIFTEEN_CJK = "一二三四五六七八九十一二三四五";

function makeMinimalProject(
  root: string,
  name: string,
  options: { lines?: string[]; platform?: Platform } = {},
): string {
  const dir = join(root, name);
  const lines = (options.lines ?? ["一行"]).map((text) => ({ text }));
  const card = CardSchema.parse({
    title: "标题",
    lines,
    platform: options.platform ?? "douyin",
  });
  const template = resolveBuiltin("minimal");
  writeProject({
    dir,
    card,
    render: resolveRenderConfig(card, { preset: card.platform }, template.timing),
    template,
  });
  return dir;
}

function setCardPlatform(projectDir: string, platform: Platform): void {
  const cardPath = join(projectDir, CARD_FILE);
  const text = readFileSync(cardPath, "utf8");
  const next = text.replace(/^platform: \w+$/m, `platform: ${platform}`);
  assert.notEqual(next, text, "precondition: card.yaml carries a platform line to edit");
  writeFileSync(cardPath, next);
}

// Same browser guard as render.e2e.test.ts: skip when Chromium is unavailable
// or on headless software-GL CI (where screenshot hangs).
function chromiumAvailable(): boolean {
  try {
    const p = chromium.executablePath();
    return !!p && existsSync(p);
  } catch {
    return false;
  }
}
const ON_CI = !!process.env.CI && process.env.KINECARD_E2E !== "1";
const SKIP = !chromiumAvailable() || ON_CI;
const e2eOpts = {
  skip: SKIP ? "Chromium not installed or e2e skipped on CI (set KINECARD_E2E=1 to force)" : false,
};

test("m1_platform_owner_project_mode: check lints a mismatched project with card.yaml's platform, not render.json's", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m1-check-"));
  const dir = makeMinimalProject(root, "my-card", { lines: [FIFTEEN_CJK], platform: "douyin" });
  const stored = loadRenderConfig(join(dir, RENDER_FILE));
  assert.equal(stored.preset, "douyin", "precondition: render.json stores the douyin preset");

  setCardPlatform(dir, "bilibili");

  const result = checkSet([dir]);
  const checked = result.cards[0];
  assert.equal(checked.render.preset, "bilibili", "card.yaml owns the platform");
  assert.deepEqual(checked.render.size, PLATFORM_PRESETS.bilibili.size);
  assert.deepEqual(checked.render.safeZone, PLATFORM_PRESETS.bilibili.safeZone);
  assert.equal(checked.render.fps, stored.fps, "render.json fps is preserved");
  assert.deepEqual(checked.render.timing, stored.timing, "render.json timing is preserved");

  // Safe-zone lint is calibrated to bilibili (~0%), not the stale douyin (~3%).
  const warnings = result.issues.filter((i) => i.kind === "safe-zone");
  assert.ok(warnings.length >= 1, "the 15-CJK line still reports its bilibili-calibrated overflow");
  assert.match(warnings[0].message, /~0%/);
  assert.doesNotMatch(warnings[0].message, /~3%/);
});

test("m1_platform_owner_project_mode: check's duration cap follows card.yaml's platform", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m1-dur-"));
  // 12 lines @ 5000ms per line: 1400 + 12*5000 + 600 + 1200 = 63.2s — under
  // bilibili's 180s cap, over douyin's 60s cap.
  const lines = Array.from({ length: 12 }, () => "一行");
  const dir = makeMinimalProject(root, "long-card", { lines, platform: "douyin" });
  const renderJsonPath = join(dir, RENDER_FILE);
  const rj = JSON.parse(readFileSync(renderJsonPath, "utf8"));
  rj.timing.perLineMs = 5000;
  writeFileSync(renderJsonPath, JSON.stringify(rj, null, 2));
  const totalMs = 1400 + 12 * 5000 + 600 + 1200;
  assert.equal(totalMs, 63200, "precondition: fixture duration is 63.2s");

  setCardPlatform(dir, "bilibili");
  const bili = checkSet([dir]);
  assert.equal(bili.cards[0].render.preset, "bilibili");
  assert.equal(
    bili.issues.filter((i) => i.kind === "duration").length,
    0,
    "63.2s fits bilibili's 180s cap",
  );

  // Control: the same project whose card.yaml really is douyin still warns at 60s.
  setCardPlatform(dir, "douyin");
  const douyin = checkSet([dir]);
  const duration = douyin.issues.find((i) => i.kind === "duration");
  assert.ok(duration, "63.2s exceeds douyin's 60s cap");
  assert.match(duration.message, /douyin max of 60s/);
});

test("m1_platform_owner_project_mode: check's platform style lock compares effective platforms", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m1-lock-"));
  const a = makeMinimalProject(root, "card-a", { platform: "douyin" });
  const b = makeMinimalProject(root, "card-b", { platform: "douyin" });
  setCardPlatform(b, "bilibili");

  const result = checkSet([a, b]);
  assert.equal(result.consistent, false, "effective platforms differ");
  const lock = result.issues.filter((i) => i.kind === "style-lock");
  assert.equal(lock.length, 1);
  assert.equal(lock[0].input, b);
  assert.match(lock[0].message, /bilibili.*douyin/);
});

test("m1_platform_owner_project_mode: a matching project keeps render.json unchanged (control)", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m1-match-"));
  const dir = join(root, "matched");
  const card = CardSchema.parse({ title: "标题", lines: [{ text: "一行" }], platform: "douyin" });
  const template = resolveBuiltin("minimal");
  const stored = resolveRenderConfig(
    card,
    { preset: "douyin", fps: 12 },
    { titleMs: 1000, perLineMs: 900, lineInMs: 500, outroMs: 800 },
  );
  stored.size = [720, 1280];
  stored.safeZone = { top: 0.1, bottom: 0.2, left: 0.05, right: 0.05 };
  writeProject({ dir, card, render: stored, template });

  const onDisk = loadRenderConfig(join(dir, RENDER_FILE));
  const result = checkSet([dir]);
  const checked = result.cards[0];
  assert.deepEqual(checked.render, onDisk, "matching platform keeps render.json's explicit size/safeZone/timing");
  assert.deepEqual(checked.warnings, lintCard(card, onDisk, checked.metrics));
  assert.equal(result.consistent, true);
});

test("m1_platform_owner_project_mode: project re-render uses card.yaml's platform without rewriting render.json", e2eOpts, async () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m1-render-"));
  const dir = makeMinimalProject(root, "my-card", { lines: [FIFTEEN_CJK], platform: "douyin" });
  const renderJsonPath = join(dir, RENDER_FILE);
  const before = readFileSync(renderJsonPath, "utf8");

  setCardPlatform(dir, "bilibili");
  const configured = loadRenderConfig(renderJsonPath);
  assert.equal(configured.preset, "douyin", "precondition: render.json still stores douyin");

  const result = await render({ input: dir, fps: 2 });
  const safeZone = result.warnings.filter((w) => w.kind === "safe-zone");
  assert.ok(safeZone.length >= 1, "the 15-CJK line still reports its bilibili-calibrated overflow");
  assert.match(safeZone[0].message, /~0%/);
  assert.doesNotMatch(safeZone[0].message, /~3%/);
  assert.equal(readFileSync(renderJsonPath, "utf8"), before, "render.json on disk is untouched");
});

// ---------------------------------------------------------------------------
// v0.8.0 m2 — bare card.yaml check uses the renderer's default minimal
// template calibration (timing + font ratios + line chrome).
// ---------------------------------------------------------------------------

const FOURTEEN_CJK = "一二三四五六七八九十一二三四";

test("m2_bare_card_check_template_lint: 15-CJK bare card warns ~3% like render", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m2-"));
  const cardPath = join(root, "card15.yaml");
  writeFileSync(
    cardPath,
    `title: 标题\nlines:\n  - text: ${FIFTEEN_CJK}\nplatform: douyin\n`,
  );
  const card = loadCard(cardPath);
  const minimal = resolveBuiltin("minimal");
  const expected = lintCard(
    card,
    resolveRenderConfig(card, {}, minimal.timing),
    { fontRatios: minimal.fontRatios, lineChromeVw: minimal.lineChromeVw },
  );
  assert.ok(
    expected.some((w) => w.kind === "safe-zone" && /line 1 overflows the safe zone by ~3%/.test(w.message)),
    "precondition: render's default minimal calibration warns ~3% for 15 CJK",
  );

  const result = checkSet([cardPath]);
  assert.deepEqual(result.cards[0].warnings, expected);
  assert.equal(result.cards[0].render.timing.titleMs, minimal.timing.titleMs);
  assert.deepEqual(result.cards[0].metrics, {
    fontRatios: minimal.fontRatios,
    lineChromeVw: minimal.lineChromeVw,
  });
});

test("m2_bare_card_check_template_lint: 14-CJK bare card stays warning-free like render", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m2-ok-"));
  const cardPath = join(root, "card14.yaml");
  writeFileSync(
    cardPath,
    `title: 标题\nlines:\n  - text: ${FOURTEEN_CJK}\nplatform: douyin\n`,
  );
  const card = loadCard(cardPath);
  const minimal = resolveBuiltin("minimal");
  const expected = lintCard(
    card,
    resolveRenderConfig(card, {}, minimal.timing),
    { fontRatios: minimal.fontRatios, lineChromeVw: minimal.lineChromeVw },
  );
  assert.equal(expected.filter((w) => w.kind === "safe-zone").length, 0);

  const result = checkSet([cardPath]);
  assert.deepEqual(result.cards[0].warnings, expected);
  assert.equal(result.cards[0].warnings.length, 0);
});

// ---------------------------------------------------------------------------
// v0.8.0 m3 — writeProject publishes card.yaml last and rolls back partial
// files so a failed write never leaves an unrecoverable half-project.
// ---------------------------------------------------------------------------

function projectInputs() {
  const card = CardSchema.parse({
    title: "标题",
    lines: [{ text: "一行" }],
    platform: "douyin",
  });
  const template = resolveBuiltin("minimal");
  const render = resolveRenderConfig(card, {}, template.timing);
  return { card, template, render };
}

test("m3_project_write_order_and_rollback: a blocked render.json write leaves no card.yaml", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m3-a-"));
  const dir = join(root, "blocked");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, RENDER_FILE)); // a directory where render.json belongs
  const { card, template, render } = projectInputs();

  assert.throws(() => writeProject({ dir, card, render, template }));
  assert.equal(existsSync(join(dir, CARD_FILE)), false);
  assert.equal(isProjectDir(dir), false, "a failed write must not publish the identity marker");

  // Retry after removing the blocker completes.
  rmSync(join(dir, RENDER_FILE), { recursive: true, force: true });
  writeProject({ dir, card, render, template });
  assert.equal(isProjectDir(dir), true);
  for (const f of ["template.html", "style.css", "template.js"]) {
    assert.ok(existsSync(join(dir, TEMPLATE_DIR, f)), `retry writes template/${f}`);
  }
});

test("m3_project_write_order_and_rollback: failure after partial writes cleans them up", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m3-b-"));
  const dir = join(root, "blocked-template");
  // render.json and template/template.html are written before style.css fails.
  mkdirSync(join(dir, TEMPLATE_DIR, "style.css"), { recursive: true });
  const { card, template, render } = projectInputs();

  assert.throws(() => writeProject({ dir, card, render, template }));
  assert.equal(isProjectDir(dir), false);
  assert.equal(existsSync(join(dir, CARD_FILE)), false);
  assert.equal(existsSync(join(dir, RENDER_FILE)), false, "partial render.json removed");
  assert.equal(
    existsSync(join(dir, TEMPLATE_DIR, "template.html")),
    false,
    "partial template file removed",
  );

  rmSync(join(dir, TEMPLATE_DIR, "style.css"), { recursive: true, force: true });
  writeProject({ dir, card, render, template });
  assert.equal(isProjectDir(dir), true);
  assert.ok(existsSync(join(dir, TEMPLATE_DIR, "style.css")));
});

test("m3_project_write_order_and_rollback: a successful fresh scaffold still writes every file", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m3-ok-"));
  const dir = join(root, "fresh");
  const { card, template, render } = projectInputs();
  writeProject({ dir, card, render, template });
  assert.equal(isProjectDir(dir), true);
  assert.ok(existsSync(join(dir, RENDER_FILE)));
  for (const f of ["template.html", "style.css", "template.js"]) {
    assert.ok(existsSync(join(dir, TEMPLATE_DIR, f)));
  }
});

// ---------------------------------------------------------------------------
// v0.8.0 m4 — encode writes a temp sibling and atomically renames on success,
// so a failed encode never truncates the previous valid out.mp4.
// ---------------------------------------------------------------------------

// 1x1 PNG — enough for ffmpeg to open the output and fail on a bad target size.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function frameDirWithOnePng(root: string): string {
  const frameDir = join(root, "frames");
  mkdirSync(frameDir, { recursive: true });
  writeFileSync(join(frameDir, "frame-000000.png"), TINY_PNG);
  return frameDir;
}

test("m4_atomic_encode_output: a failed encode preserves the previous out.mp4 and leaves no temp file", async () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m4-fail-"));
  const frameDir = frameDirWithOnePng(root);
  const outFile = join(root, "out.mp4");
  const previous = Buffer.from("previous-valid-render-bytes");
  writeFileSync(outFile, previous);

  // 15x15 is invalid for libx264+yuv420p: ffmpeg opens its output then exits 1.
  await assert.rejects(() => encode({ frameDir, fps: 1, size: [15, 15], outFile }), /ffmpeg exited/);
  assert.deepEqual(readFileSync(outFile), previous, "previous valid output must survive");
  assert.deepEqual(readdirSync(root).sort(), ["frames", "out.mp4"], "no temp file left behind");
});

test("m4_atomic_encode_output: a successful encode writes a valid MP4 and leaves no temp file", async () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m4-ok-"));
  const frameDir = frameDirWithOnePng(root);
  const outFile = join(root, "out.mp4");

  await encode({ frameDir, fps: 1, size: [16, 16], outFile });
  const bytes = readFileSync(outFile);
  assert.ok(bytes.length > 1024, "encoded MP4 is non-trivial");
  assert.equal(bytes.toString("latin1", 4, 8), "ftyp");
  assert.deepEqual(readdirSync(root).sort(), ["frames", "out.mp4"], "no temp file left behind");
});

// ---------------------------------------------------------------------------
// v0.8.0 m5 — normalize palette equivalence before the style-lock comparison.
// ---------------------------------------------------------------------------

function writeBareCard(root: string, name: string, paletteLine = ""): string {
  const p = join(root, name);
  writeFileSync(
    p,
    `title: 标题\nlines:\n  - text: 一行\nplatform: douyin\n${paletteLine}${paletteLine ? "\n" : ""}`,
  );
  return p;
}

test("m5_stylelock_palette_equivalence: absent vs empty and equivalent hex spellings stay consistent", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m5-"));
  const cases: Array<[string, string, string, string]> = [
    ["a.yaml", "b.yaml", "", "palette: {}"],
    ["c.yaml", "d.yaml", "palette: { accent: '#fff' }", "palette: { accent: '#FFFFFF' }"],
    ["e.yaml", "f.yaml", "palette: { accent: '#ff375f' }", "palette: { accent: '#FF375F' }"],
  ];
  for (const [a, b, palA, palB] of cases) {
    const first = writeBareCard(root, a, palA);
    const second = writeBareCard(root, b, palB);
    const result = checkSet([first, second]);
    assert.equal(
      result.consistent,
      true,
      `${palA || "(absent)"} and ${palB || "(absent)"} render identically and must stay style-locked`,
    );
  }
});

test("m5_stylelock_palette_equivalence: a genuinely different colour still fails and is named", () => {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-m5-diff-"));
  const first = writeBareCard(root, "a.yaml", "palette: { accent: '#ff375f' }");
  const second = writeBareCard(root, "b.yaml", "palette: { accent: '#FFFFFF' }");
  const result = checkSet([first, second]);
  assert.equal(result.consistent, false);
  const lock = result.issues.filter((i) => i.kind === "style-lock");
  assert.equal(lock.length, 1);
  assert.equal(lock[0].input, second);
  assert.match(lock[0].message, /palette differs from a\.yaml/);
});

// ---------------------------------------------------------------------------
// v0.8.0 m6 — partial/corrupt bundled CJK font coverage is warned, never silent.
// ---------------------------------------------------------------------------

const REGULAR_FONT = BUNDLED_FONT_FILES.find((f) => f.weight === 400)!;
const BOLD_FONT = BUNDLED_FONT_FILES.find((f) => f.weight === 700)!;

function makeFontDir(files: string[], corrupt: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "kc-v080-fonts-"));
  for (const f of files) {
    const p = join(dir, f);
    if (corrupt.includes(f)) writeFileSync(p, "not a valid woff2");
    else copyFileSync(join(__dirname, "..", "assets", "fonts", f), p);
  }
  return dir;
}

test("m6_partial_font_fallback_warning: missing Bold (Regular present) warns naming the weight", () => {
  const state = readBundledFontFaces(makeFontDir([REGULAR_FONT.file]));
  assert.deepEqual(state.missing.map((f) => f.weight), [700]);
  assert.equal(state.present.length, 1);
  assert.ok(state.css.includes("KineCJK"), "Regular face is still injected");
  const warnings = bundledFontWarnings(state);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /700/);
  assert.match(warnings[0], /Bold/);
  assert.match(warnings[0], /not found/);
});

test("m6_partial_font_fallback_warning: both weights present emits no font warning", () => {
  const state = readBundledFontFaces(makeFontDir([REGULAR_FONT.file, BOLD_FONT.file]));
  assert.equal(state.missing.length, 0);
  assert.equal(state.present.length, 2);
  assert.deepEqual(bundledFontWarnings(state), []);
});

test("m6_partial_font_fallback_warning: both weights missing keeps the whole-set warning", () => {
  const state = readBundledFontFaces(makeFontDir([]));
  assert.equal(state.css, "");
  const warnings = bundledFontWarnings(state);
  assert.ok(
    warnings.some((w) => w.includes("bundled CJK webfont not found — renders may differ across machines")),
    "the existing missing-webfont warning must still fire",
  );
  assert.ok(warnings.some((w) => /400/.test(w) && /Regular/.test(w)));
  assert.ok(warnings.some((w) => /700/.test(w) && /Bold/.test(w)));
});

test("m6_partial_font_fallback_warning: an unloaded face is warned, not swallowed", () => {
  const state = readBundledFontFaces(makeFontDir([REGULAR_FONT.file, BOLD_FONT.file]));
  const warnings = bundledFontWarnings({ ...state, failedWeights: [700] });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /700/);
  assert.match(warnings[0], /Bold/);
  assert.match(warnings[0], /failed to load/);
});

async function captureOneFrame(
  fontsDir: string,
): Promise<{ warnings: string[]; frames: number }> {
  const root = mkdtempSync(join(tmpdir(), "kc-v080-capture-"));
  const outDir = join(root, "frames");
  mkdirSync(outDir);
  // A fontless template so only the injected bundled faces are under test (the
  // built-in templates' style.css also references the real repo font files).
  const templateHtmlPath = join(root, "template.html");
  writeFileSync(
    templateHtmlPath,
    `<!doctype html><html><head><style>body{margin:0}</style></head>` +
      `<body><div style="font-family:KineCJK">中文</div>` +
      `<script>window.KineCard={seek:function(t){}}</script></body></html>`,
  );
  const card = CardSchema.parse({
    title: "字体",
    lines: [{ text: "一行" }],
    platform: "douyin",
  });
  const template = resolveBuiltin("minimal");
  const renderCfg = resolveRenderConfig(
    card,
    { fps: 1, timing: { titleMs: 100, perLineMs: 100, lineInMs: 50, outroMs: 50 } },
    template.timing,
  );
  renderCfg.size = [180, 320];
  const warnings: string[] = [];
  const frames = await captureFrames({
    templateHtmlPath,
    card,
    render: renderCfg,
    durationMs: 200,
    outDir,
    fontsDir,
    onWarning: (m) => warnings.push(m),
  });
  return { warnings, frames: frames.length };
}

test("m6_partial_font_fallback_warning: corrupt Bold face warns through frame capture", e2eOpts, async () => {
  const fontsDir = makeFontDir([REGULAR_FONT.file, BOLD_FONT.file], [BOLD_FONT.file]);
  const { warnings, frames } = await captureOneFrame(fontsDir);
  assert.ok(frames >= 1, "capture still succeeds with a degraded font");
  assert.ok(
    warnings.some((w) => /700/.test(w) && /Bold/.test(w) && /failed to load/.test(w)),
    `expected a warning naming the unloaded 700 Bold face, got: ${JSON.stringify(warnings)}`,
  );
});

test("m6_partial_font_fallback_warning: both present captures without font warnings", e2eOpts, async () => {
  const { warnings, frames } = await captureOneFrame(makeFontDir([REGULAR_FONT.file, BOLD_FONT.file]));
  assert.ok(frames >= 1);
  assert.deepEqual(warnings, []);
});

test("m6_partial_font_fallback_warning: both missing warns and still captures", e2eOpts, async () => {
  const { warnings, frames } = await captureOneFrame(makeFontDir([]));
  assert.ok(frames >= 1, "capture degrades to a warning, never a hard failure");
  assert.ok(
    warnings.some((w) => w.includes("bundled CJK webfont not found — renders may differ across machines")),
    `expected the existing whole-set font warning, got: ${JSON.stringify(warnings)}`,
  );
});
