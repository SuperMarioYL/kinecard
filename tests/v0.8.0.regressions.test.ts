/*
 * v0.8.0 m1 regressions — project re-render and `kinecard check` derive the
 * effective platform preset from card.yaml (the documented platform owner)
 * instead of trusting a stale render.json preset. Before the fix, editing
 * card.yaml `platform: douyin` -> `bilibili` during project mode left render.json's
 * douyin safeZone and 60s duration cap in force, and check linted with them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import {
  CardSchema,
  PLATFORM_PRESETS,
  loadRenderConfig,
  resolveRenderConfig,
  type Platform,
} from "../src/schema";
import { resolveBuiltin } from "../src/templates";
import { writeProject, CARD_FILE, RENDER_FILE } from "../src/project";
import { checkSet } from "../src/check";
import { lintCard, render } from "../src/render";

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
