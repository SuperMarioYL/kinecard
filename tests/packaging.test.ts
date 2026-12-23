import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The npm package must ship every file the installed CLI reads at runtime.
// v0.4.0 omitted VERSION from `files`, so an installed package fell back to
// `kinecard --version` → 0.0.0 (verified via npm pack --dry-run); the release
// workflow packs this tarball on every tag. This guard keeps the packaged
// surface in sync with the code's runtime reads.

function pkg(): { files?: string[]; version?: string } {
  return JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
}

function repoText(rel: string): string {
  return readFileSync(join(__dirname, "..", rel), "utf8");
}

test("the npm tarball ships VERSION (cli.ts version() reads <root>/VERSION)", () => {
  assert.ok(
    (pkg().files ?? []).includes("VERSION"),
    "package.json files must include VERSION — otherwise --version prints the 0.0.0 fallback",
  );
});

test("the npm tarball ships the runtime-read asset directories", () => {
  const files = pkg().files ?? [];
  assert.ok(files.includes("templates"), "builtinTemplatesDir() reads <root>/templates");
  assert.ok(files.includes("assets/fonts"), "bundledFontsDir() reads <root>/assets/fonts");
});

test("version surfaces agree (VERSION, package.json, package-lock, CHANGELOG, site)", () => {
  const version = repoText("VERSION").trim();
  assert.equal(pkg().version, version, "package.json version must match VERSION");
  const lock = JSON.parse(repoText("package-lock.json")) as {
    version?: string;
    packages?: Record<string, { version?: string }>;
  };
  assert.equal(lock.version, version, "package-lock.json version must match VERSION");
  assert.equal(
    lock.packages?.[""]?.version,
    version,
    "package-lock root package version must match VERSION",
  );
  assert.match(
    repoText("CHANGELOG.md"),
    new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m"),
    "CHANGELOG.md must have an entry for the current version",
  );
  const site = JSON.parse(repoText("web/site.json")) as {
    meta?: { content_version?: string };
  };
  assert.equal(site.meta?.content_version, `v${version}`, "site content_version must match VERSION");
});

test("the website demo steps match the recorded demo results verbatim", () => {
  const record = JSON.parse(repoText("docs/demo-results.json")) as {
    steps?: { command: string; output: string }[];
  };
  const site = JSON.parse(repoText("web/site.json")) as {
    demo?: { steps?: { command: string; output: string }[] };
  };
  assert.ok((record.steps?.length ?? 0) > 0, "demo-results.json must record at least one step");
  assert.equal(site.demo?.steps?.length, record.steps?.length);
  for (let i = 0; i < (record.steps?.length ?? 0); i++) {
    assert.equal(site.demo?.steps?.[i]?.command, record.steps?.[i]?.command);
    assert.equal(site.demo?.steps?.[i]?.output, record.steps?.[i]?.output);
  }
});
