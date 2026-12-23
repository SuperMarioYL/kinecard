/**
 * frames.ts — the frame engine (Playwright headless Chromium).
 *
 * A template exposes a single pure contract: `window.KineCard.seek(tMs)` sets
 * every DOM/animation state as a function of time ONLY (no wall-clock CSS
 * transitions). That is what makes the render deterministic: we open the
 * template page once, then for each frame we `seek(t)` and screenshot. Same
 * input → same pixels.
 */
import { chromium, type Browser } from "playwright";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Card, RenderConfig } from "./schema";

/** Absolute path to the bundled CJK webfont directory (Noto Sans SC subset, OFL). */
export function bundledFontsDir(): string {
  // dist/frames.js → ../assets/fonts ; src/frames.ts (tsx dev) → ../assets/fonts
  return join(__dirname, "..", "assets", "fonts");
}

/**
 * `@font-face` rules for the bundled CJK font, injected into every template at
 * render time. This is what makes 中文 render byte-identically **offline, with
 * zero network** regardless of the host OS's installed fonts — and regardless
 * of whether the template is a built-in or a copied project (a relative
 * `url(...)` in the template CSS would break once the template is copied into a
 * project, so we inject an absolute `file://` URL here instead). Templates lead
 * their font stack with `'KineCJK'`, so this face wins whenever it loads.
 */
export interface BundledFontFile {
  weight: number;
  file: string;
}

/** The bundled CJK weights every install is expected to ship (400 + 700). */
export const BUNDLED_FONT_FILES: readonly BundledFontFile[] = [
  { weight: 400, file: "NotoSansSC-KineCard-Regular.woff2" },
  { weight: 700, file: "NotoSansSC-KineCard-Bold.woff2" },
];

export interface BundledFontFaces {
  css: string;
  /** Present (injected) weights. */
  present: BundledFontFile[];
  /** Expected weights whose woff2 file is absent. */
  missing: BundledFontFile[];
}

/** Read the bundled font directory and report what is present vs. missing. */
export function readBundledFontFaces(dir: string = bundledFontsDir()): BundledFontFaces {
  const faces: string[] = [];
  const present: BundledFontFile[] = [];
  const missing: BundledFontFile[] = [];
  for (const f of BUNDLED_FONT_FILES) {
    const p = join(dir, f.file);
    if (!existsSync(p)) {
      missing.push(f);
      continue;
    }
    present.push(f);
    const href = pathToFileURL(p).href;
    faces.push(
      `@font-face{font-family:'KineCJK';font-weight:${f.weight};font-style:normal;` +
        `font-display:block;src:url('${href}') format('woff2');}`,
    );
  }
  return { css: faces.join(""), present, missing };
}

export function bundledFontFaceCss(dir: string = bundledFontsDir()): string {
  return readBundledFontFaces(dir).css;
}

/**
 * Warnings for the bundled-font coverage state. Pure so every branch is unit
 * testable without a browser: a missing weight, a weight whose face failed to
 * reach loaded status (corrupt/unloadable woff2), and both weights absent (the
 * original whole-set warning still fires).
 */
export function bundledFontWarnings(state: {
  present: BundledFontFile[];
  missing: BundledFontFile[];
  failedWeights?: readonly number[];
}): string[] {
  const out: string[] = [];
  if (state.present.length === 0) {
    out.push(
      "bundled CJK webfont not found — renders may differ across machines (offline CJK determinism degraded)",
    );
  }
  for (const f of state.missing) {
    out.push(
      `bundled CJK webfont ${f.weight} (${f.file}) not found — renders may differ across machines (offline CJK determinism degraded)`,
    );
  }
  const failed = new Set(state.failedWeights ?? []);
  for (const f of state.present) {
    if (failed.has(f.weight)) {
      out.push(
        `bundled CJK webfont ${f.weight} (${f.file}) failed to load — renders may differ across machines (offline CJK determinism degraded)`,
      );
    }
  }
  return out;
}

/**
 * The exact timestamps (ms) sampled for a clip. Pure — unit tested without a
 * browser. Frame `i` is shown at `t = i * 1000 / fps`; the count is rounded so
 * the last frame lands on (or just past) the final state.
 */
export function frameTimeline(fps: number, durationMs: number): number[] {
  const count = Math.max(1, Math.round((durationMs / 1000) * fps));
  const step = 1000 / fps;
  return Array.from({ length: count }, (_, i) => Math.round(i * step * 1000) / 1000);
}

export interface CaptureOptions {
  /** Absolute path to the template's `template.html`. */
  templateHtmlPath: string;
  card: Card;
  render: RenderConfig;
  durationMs: number;
  /** Directory to write `frame-000000.png …` into (must exist). */
  outDir: string;
  /** Directory holding the bundled woff2 files (defaults to bundledFontsDir()). */
  fontsDir?: string;
  onProgress?: (done: number, total: number) => void;
  /** Optional sink for non-fatal render warnings (e.g. missing bundled font). */
  onWarning?: (msg: string) => void;
}

/** Zero-padded frame filename, e.g. `frame-000042.png`. */
export function frameName(i: number): string {
  return `frame-${String(i).padStart(6, "0")}.png`;
}

// Chromium flags that shave off common sources of cross-run pixel drift.
const DETERMINISM_ARGS = [
  // CI runners (GitHub Actions ubuntu, most Docker images) run as root, where
  // Chromium's sandbox cannot initialize and the launch hangs until timeout.
  // These flags are safe for a headless, local-only render of trusted templates.
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--force-color-profile=srgb",
  "--disable-lcd-text",
  "--font-render-hinting=none",
  "--disable-partial-raster",
  "--disable-skia-runtime-opts",
  "--deterministic-mode",
  // NOTE: --run-all-compositor-stages-before-draw was removed — on a headless CI
  // runner (SwiftShader software GL) it makes page.screenshot() block until the
  // 30s timeout, because a compositor stage never signals completion. We instead
  // freeze animations at capture time (screenshot { animations: "disabled" }),
  // which is both deterministic and CI-safe.
  "--hide-scrollbars",
];

/**
 * Capture every frame of a clip to PNGs and return their absolute paths in
 * order. Requires a Playwright Chromium (auto-fetched by `playwright install`).
 */
export async function captureFrames(opts: CaptureOptions): Promise<string[]> {
  const { templateHtmlPath, card, render, durationMs, outDir, onProgress } = opts;
  const [width, height] = render.size;
  const times = frameTimeline(render.fps, durationMs);

  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ args: DETERMINISM_ARGS });
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();

    // Inject the content + manifest BEFORE any page script runs, so the
    // template renders the real card rather than its built-in preview sample.
    await page.addInitScript(
      (data: { card: Card; render: RenderConfig }) => {
        const w = window as unknown as Record<string, unknown>;
        w.__CARD__ = data.card;
        w.__RENDER__ = data.render;
        // Tell the template we drive seek() ourselves — suppress its preview loop.
        w.__KINECARD_RENDERING__ = true;
      },
      { card, render },
    );

    await page.goto(pathToFileURL(templateHtmlPath).href, { waitUntil: "load" });

    // Inject the bundled CJK webfont and block until the present weights load,
    // so the very first frame is rendered with the final font (no FOUT / no
    // reliance on host fonts). This is the determinism + offline guarantee.
    const fontFaces = readBundledFontFaces(opts.fontsDir ?? bundledFontsDir());
    if (fontFaces.css) {
      await page.addStyleTag({ content: fontFaces.css });
      // Wait for the faces to settle, then verify each present weight actually
      // reached loaded status. A corrupt/unloadable woff2 resolves without
      // throwing, so a bare catch would swallow it and render host-font glyphs
      // silently — report every weight that is not loaded via onWarning.
      const presentWeights = fontFaces.present.map((f) => f.weight);
      const failedWeights = await page.evaluate(async (weights: number[]) => {
        const fonts = (document as unknown as { fonts: FontFaceSet }).fonts;
        for (const weight of weights) {
          try {
            await fonts.load(`${weight} 60px KineCJK`);
          } catch {
            /* detected via the loaded-face status check below */
          }
        }
        try {
          await fonts.ready;
        } catch {
          /* detected via the loaded-face status check below */
        }
        const failed: number[] = [];
        const faces = Array.from(
          fonts as unknown as Iterable<{ family: string; weight: string; status: string }>,
        );
        for (const weight of weights) {
          const loaded = faces.some((face) => {
            const family = face.family.replace(/^["']|["']$/g, "");
            return (
              family === "KineCJK" &&
              String(face.weight) === String(weight) &&
              face.status === "loaded"
            );
          });
          if (!loaded) failed.push(weight);
        }
        return failed;
      }, presentWeights);
      for (const msg of bundledFontWarnings({ ...fontFaces, failedWeights })) {
        opts.onWarning?.(msg);
      }
    } else {
      // The bundled CJK webfont is absent (broken install / a copied project
      // template without fonts). Surface it instead of silently rendering with
      // host system fonts — silent degradation here breaks the byte-identical
      // offline determinism that is the project's stated moat, with no signal.
      for (const msg of bundledFontWarnings(fontFaces)) opts.onWarning?.(msg);
    }

    await page.waitForFunction(
      () => {
        const kc = (window as unknown as { KineCard?: { seek?: unknown } }).KineCard;
        return !!kc && typeof kc.seek === "function";
      },
      { timeout: 15_000 },
    );

    const paths: string[] = [];
    for (let i = 0; i < times.length; i++) {
      await page.evaluate((t) => {
        (window as unknown as { KineCard: { seek: (t: number) => void } }).KineCard.seek(t);
      }, times[i]);
      const p = join(outDir, frameName(i));
      await page.screenshot({
        path: p,
        type: "png",
        clip: { x: 0, y: 0, width, height },
        animations: "disabled",
        timeout: 60_000,
      });
      paths.push(p);
      onProgress?.(i + 1, times.length);
    }
    await context.close();
    return paths;
  } finally {
    await browser?.close();
  }
}
