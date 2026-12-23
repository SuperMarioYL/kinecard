/**
 * check.ts — the multi-card style-lock check (the m3 remainder).
 *
 * `kinecard check <input>...` answers one question: does a SET of cards share
 * one style lock? A creator rendering a course chapter wants every card to
 * carry the same platform, palette, pacing and template — this command lints
 * each card with the same safe-zone/duration linter the renderer uses, then
 * compares the style-defining fields across the set and names exactly which
 * input deviates.
 *
 * Inputs may be:
 *   - a card.yaml file          (linted with the default built-in template's calibration)
 *   - a project directory       (linted with the project template's calibration)
 *   - a set directory           (a directory without card.yaml whose direct
 *                                children are project directories — expanded)
 *
 * Per-card lint warnings are informational (parity with `render`); a style-lock
 * mismatch makes the set inconsistent and exits non-zero, so the check can
 * gate a CI or a pre-publish step. The result also carries the scope of what was
 * actually compared, so a PASS on a one-project set is not read as evidence for
 * a template comparison that never ran.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  loadCard,
  resolveProjectRenderConfig,
  resolveRenderConfig,
  type Card,
  type RenderConfig,
} from "./schema";
import { resolveBuiltin, resolveProjectTemplate, type TemplateMetrics } from "./templates";
import { lintCard, type Warning } from "./render";
import { isProjectDir, loadProject, canonicalizeBundledFontUrls, TEMPLATE_DIR } from "./project";

/** One checked input, normalized: a card plus the config it would render with. */
export interface CheckedCard {
  input: string;
  /** Display name (card file or project dir basename). */
  name: string;
  card: Card;
  render: RenderConfig;
  /** Linter calibration from the project's own template (projects only). */
  metrics: TemplateMetrics | undefined;
  /** Project directory (projects only) — the template-source comparison base. */
  projectDir?: string;
  warnings: Warning[];
}

export interface CheckIssue {
  input: string;
  kind: "safe-zone" | "duration" | "style-lock";
  message: string;
}

/** What the style-lock verdict actually measured. */
export interface CheckScope {
  /** Inputs that were linted (after set-directory expansion). */
  cards: number;
  /** Inputs backed by a KineCard project (template + render.json known). */
  projects: number;
  /** True when timing + template source were compared (needs ≥ 2 project inputs). */
  templateCompared: boolean;
}

export interface CheckResult {
  cards: CheckedCard[];
  issues: CheckIssue[];
  /** False when any style-lock issue exists (the exit-code signal). */
  consistent: boolean;
  scope: CheckScope;
}

function abs(p: string): string {
  return isAbsolute(p) ? p : resolve(process.cwd(), p);
}

/**
 * Expand set directories: an input that is a directory but NOT a KineCard
 * project stands for its direct children that ARE project directories. Card
 * files and project dirs pass through unchanged.
 */
export function expandCheckInputs(inputs: string[]): string[] {
  const out: string[] = [];
  for (const raw of inputs) {
    const p = abs(raw);
    let isDir = false;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      isDir = false; // a missing path surfaces later as a load error
    }
    if (isDir && !isProjectDir(p)) {
      for (const child of readdirSync(p).sort()) {
        const cp = join(p, child);
        if (statSync(cp).isDirectory() && isProjectDir(cp)) out.push(cp);
      }
      continue;
    }
    out.push(p);
  }
  return out;
}

/** Load one input into the normalized CheckedCard shape. */
function loadCheckedCard(input: string): CheckedCard {
  let isDir = false;
  try {
    isDir = statSync(input).isDirectory();
  } catch {
    /* fall through — loadCard/loadProject will give the readable error */
  }
  if (isDir) {
    const proj = loadProject(input);
    const template = resolveProjectTemplate(input);
    const metrics: TemplateMetrics = {
      fontRatios: template.fontRatios,
      lineChromeVw: template.lineChromeVw,
    };
    return {
      input,
      name: basename(input),
      card: proj.card,
      // card.yaml owns the platform: reconcile a stale render.json preset to
      // card.platform (keeping render.json's fps/timing/safe zone when they
      // agree) so lint, the duration cap and the platform style lock all use
      // the same effective config the project re-render would use.
      render: resolveProjectRenderConfig(proj.card, proj.render),
      metrics,
      projectDir: input,
      warnings: [],
    };
  }
  const card = loadCard(input);
  // A bare card lints the way a plain `render` would (card mode defaults to the
  // built-in `minimal` template): thread that template's designed timing into
  // resolveRenderConfig and its {fontRatios, lineChromeVw} into lintCard, so
  // bare-card check matches the renderer's default calibration instead of
  // silently using schema-default pacing and no line-chrome subtraction.
  const template = resolveBuiltin("minimal");
  return {
    input,
    name: basename(input),
    card,
    render: resolveRenderConfig(card, {}, template.timing),
    metrics: { fontRatios: template.fontRatios, lineChromeVw: template.lineChromeVw },
    warnings: [],
  };
}

/** Order-insensitive JSON so {bg, accent} === {accent, bg} for comparisons. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return (
      "{" +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(v);
}

/**
 * Canonicalize a palette to the semantic override map the templates render:
 * an absent palette renders identically to `{}` (both `card.palette || {}` in
 * template.js), and equivalent hex spellings (`#fff`, `#FFFFFF`, `#ffffff`)
 * render the same CSS colour. Dropping undefined keys and expanding every hex
 * to lowercase 6-digit form lets the style lock compare rendered style instead
 * of spelling; genuinely different colours stay distinct.
 */
function normalizePalette(palette: Card["palette"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!palette) return out;
  for (const [key, value] of Object.entries(palette)) {
    if (typeof value !== "string") continue;
    const digits = value.slice(1).toLowerCase();
    out[key] = "#" + (digits.length === 3 ? digits.replace(/./g, (c) => c + c) : digits);
  }
  return out;
}

const TEMPLATE_FILES = ["template.html", "style.css", "template.js"] as const;

/** The three template source files of a project, as comparable strings. */
function readTemplateSources(projectDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of TEMPLATE_FILES) {
    const raw = readFileSync(join(projectDir, TEMPLATE_DIR, f), "utf8");
    // style.css is the one file writeProject rewrites: its bundled-font URL holds
    // this install's absolute path. Normalize that out so the lock compares the
    // style, not the machine that scaffolded the card (a teammate's copy of the
    // same template must not read as a different template).
    out[f] = f === "style.css" ? canonicalizeBundledFontUrls(raw) : raw;
  }
  return out;
}

/**
 * Lint every input, then compare the style-defining fields across the set:
 * platform + palette against the first input (the reference), and timing +
 * template source between project inputs against the first PROJECT input.
 *
 * The template reference is a project, not necessarily cards[0]: gating those
 * comparisons on the first input's type let a mixed set with a leading
 * card.yaml skip every project-vs-project comparison and report PASS.
 */
export function checkSet(inputs: string[]): CheckResult {
  const expanded = expandCheckInputs(inputs);
  if (expanded.length === 0) {
    throw new Error("check: no card.yaml files or KineCard projects found in the given inputs");
  }
  const cards = expanded.map(loadCheckedCard);
  const issues: CheckIssue[] = [];

  // Per-card lint — informational, same linter + calibration as render.
  for (const c of cards) {
    c.warnings = lintCard(c.card, c.render, c.metrics);
    for (const w of c.warnings) {
      issues.push({ input: c.input, kind: w.kind, message: w.message });
    }
  }

  // Cross-card style lock, against the first input as the platform/palette
  // reference.
  const ref = cards[0];
  const refPalette = canonicalJson(normalizePalette(ref.card.palette));
  for (const c of cards.slice(1)) {
    if (c.render.preset !== ref.render.preset) {
      issues.push({
        input: c.input,
        kind: "style-lock",
        message: `platform ${c.render.preset} differs from ${ref.name}'s ${ref.render.preset}`,
      });
    }
    if (canonicalJson(normalizePalette(c.card.palette)) !== refPalette) {
      issues.push({
        input: c.input,
        kind: "style-lock",
        message: `palette differs from ${ref.name} (one sets it, the other doesn't, or the colours differ)`,
      });
    }
  }

  // Timing + template source are project-level properties; compare every project
  // input against the first project input, whatever cards[0] is.
  const projectCards = cards.filter((c) => c.projectDir);
  const templateRef = projectCards[0];
  const templateRefSources =
    templateRef?.projectDir ? readTemplateSources(templateRef.projectDir) : undefined;
  for (const c of projectCards) {
    if (!templateRef || !templateRefSources || !c.projectDir || c === templateRef) continue;
    if (canonicalJson(c.render.timing) !== canonicalJson(templateRef.render.timing)) {
      issues.push({
        input: c.input,
        kind: "style-lock",
        message: `timing differs from ${templateRef.name} (render.json pacing is part of the style lock)`,
      });
    }
    const cTemplate = readTemplateSources(c.projectDir);
    for (const f of TEMPLATE_FILES) {
      if (cTemplate[f] !== templateRefSources[f]) {
        issues.push({
          input: c.input,
          kind: "style-lock",
          message: `template/${f} differs from ${templateRef.name}'s — the set does not share one template`,
        });
      }
    }
  }

  return {
    cards,
    issues,
    consistent: !issues.some((i) => i.kind === "style-lock"),
    scope: {
      cards: cards.length,
      projects: projectCards.length,
      templateCompared: projectCards.length >= 2,
    },
  };
}
