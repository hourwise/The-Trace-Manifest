import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  extractReferences,
  resolveReferences,
  renderDossier,
  MAX_DOSSIER_REFERENCES,
  type DossierBlock,
  type ResolvedReference,
} from "../src/lib/server/dossier-references";

const SAMPLE_BF60 = readFileSync("tests/fixtures/dossiers/bf60-2909.assessment.md", "utf8");
const SAMPLE_NEUTRINO = readFileSync("tests/fixtures/dossiers/pkt-e2e-fermion-neutrino-2-20261224-1798120244876.assessment.md", "utf8");

const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");
const MIGRATION_0084 = readFileSync("db/migration-0084-engram-relations-and-platforms.sql", "utf8");

function engramDb(withTables = true): SQLiteD1 {
  const db = new SQLiteD1();
  if (withTables) {
    db.sqlite.exec(MIGRATION_0083);
    db.sqlite.exec(MIGRATION_0084);
  }
  return db;
}

function seedEngram(db: SQLiteD1): void {
  const engine = db.sqlite.prepare(
    "INSERT INTO inference_engines (id, slug, name, repo_url, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  engine.run("detta", "detta", "Detta", "https://github.com/fermion-research/detta", "2026-12-24 08:00:00");
  engine.run("llama-cpp", "llama-cpp", "llama.cpp", "https://github.com/ggml-org/llama.cpp", "2026-12-23 06:13:22");
  engine.run("evil-engine", "evil-engine", "Evil Engine", "javascript:alert(1)", "2026-12-24 08:00:00");
  engine.run("bare-engine", "bare-engine", "Bare Engine", null, "2026-12-24 08:00:00");

  const variant = db.sqlite.prepare(
    `INSERT INTO model_variants
       (id, model_family, display_name, total_params_b, active_params_b, quant_format, weight_size_gib, max_context, hf_repo, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  variant.run("neutrino-2-26b-detta", "Neutrino", "Neutrino-2 26.4B (DETTA-11x)", 26.4, 26.4, "DETTA-11x", 4.8, 131072,
    "FermionResearch/neutrino-2-26b-detta", "2026-12-24 08:30:00");
  variant.run("no-hf-model", "Test", "Model Without HF", 7, 7, "Q4_K_M", 4.5, 8192, null, "2026-12-20 10:00:00");
  variant.run("evil-hf-model", "Test", "Model With Unsafe HF", 7, 7, "Q4_K_M", 4.5, 8192, "javascript:evil/repo", "2026-12-20 10:00:00");

  const hardware = db.sqlite.prepare(
    `INSERT INTO hardware_profiles (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const slugs = [
    "rtx-4060-ti-16gb", "rtx-5060-ti-16gb", "tesla-p100-16gb", "rk3588-orange-pi-5-16gb",
    "instinct-mi50-16gb", "cmp-100hx-16gb", "rtx-4090-48gb-mod", "radeon-vii-16gb",
  ];
  for (const slug of slugs) hardware.run(slug, slug, slug, "Test Vendor", "test-arch", 16, 300, "2026-12-23 06:13:22");

  const compat = db.sqlite.prepare(
    `INSERT INTO engine_hardware_compatibility (id, hardware_group, hardware_arch, engine_slug, backend, os_family, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  compat.run("compat-arm64-rpi5-cpu", "Raspberry Pi 5", "arm64", "llama-cpp", "cpu", "linux", "supported", "2026-12-23 06:13:22");
  compat.run("compat-strix-halo-rocm", "Strix Halo", "gfx1151", "llama-cpp", "rocm", "linux", "patched", "2026-12-23 06:13:22");
  compat.run("compat-nvidia-blackwell-llamacpp", "Blackwell", "sm_120", "llama-cpp", "cuda13", "linux", "supported", "2026-12-23 06:13:22");
}

const BF60_STORY = {
  id: 1,
  primarySourceUrl: "https://micahflee.com/heres-how-anyone-can-easily-use-private-open-weight-models/",
  publishedAt: "2026-11-21T09:00:00Z",
};
const NEUTRINO_STORY = {
  id: 2,
  primarySourceUrl: "https://fermion.example/neutrino-2-release",
  publishedAt: "2026-12-24T05:00:00Z",
};

function joinBlocks(blocks: DossierBlock[]): string {
  return blocks
    .map((block) =>
      block.segments.map((segment) => (segment.kind === "reference" ? segment.token : segment.text)).join(""),
    )
    .join("\n\n");
}

function stripMarkers(md: string): string {
  return md.replace(/\r\n?/g, "\n").trim().replace(/^#{1,6} /gm, "").replace(/\*\*/g, "");
}

test("extractReferences finds bracketed and inline-code forms in both samples", () => {
  const bf60 = extractReferences(SAMPLE_BF60);
  assert.ok(bf60.includes("S1"));
  // Sample 1 writes the Engram records as inline code, not brackets.
  assert.ok(bf60.includes("ENGRAM-HW-rtx-4060-ti-16gb"));
  assert.ok(bf60.includes("ENGRAM-COMPAT-compat-arm64-rpi5-cpu"));
  assert.equal(new Set(bf60).size, bf60.length, "tokens are de-duplicated");

  const neutrino = extractReferences(SAMPLE_NEUTRINO);
  assert.ok(neutrino.includes("S1"));
  assert.ok(neutrino.includes("ENGRAM-ENG-detta"));
  assert.ok(neutrino.includes("ENGRAM-MOD-neutrino-2-26b-detta"));
  assert.ok(neutrino.includes("ENGRAM-HW-radeon-vii-16gb"));
  assert.ok(neutrino.includes("ENGRAM-COMPAT-compat-nvidia-blackwell-llamacpp"));

  // Order follows first appearance.
  assert.ok(bf60.indexOf("S1") < bf60.indexOf("ENGRAM-COMPAT-compat-arm64-rpi5-cpu"));
});

test("S1 resolves to the story's primary source URL; S2 and evidence refs stay unresolved", async () => {
  const db = engramDb();
  seedEngram(db);
  const refs = extractReferences(SAMPLE_BF60);
  const resolved = await resolveReferences(db.asD1(), BF60_STORY, [...refs, "S2", "E2"]);

  const s1 = resolved.get("S1");
  assert.ok(s1?.resolved);
  assert.equal(s1.url, BF60_STORY.primarySourceUrl);
  assert.equal(s1.date, null);
  assert.equal(s1.typeLabel, "Story source (primary)");

  for (const token of ["S2", "E2"]) {
    const entry = resolved.get(token);
    assert.ok(entry, "every extracted reference gets a list entry");
    assert.equal(entry.resolved, false);
    assert.equal(entry.url, null);
    assert.equal(entry.typeLabel, "Internal research note, not publicly available");
  }
  db.close();
});

test("ENGRAM-HW and ENGRAM-COMPAT records resolve from the seeded matrix (sample 1)", async () => {
  const db = engramDb();
  seedEngram(db);
  const resolved = await resolveReferences(db.asD1(), BF60_STORY, extractReferences(SAMPLE_BF60));

  const hw = resolved.get("ENGRAM-HW-rtx-4060-ti-16gb");
  assert.ok(hw?.resolved);
  assert.equal(hw.typeLabel, "Hardware record");
  assert.equal(hw.url, "/hardware");
  assert.equal(hw.date, "2026-12-23");

  const compat = resolved.get("ENGRAM-COMPAT-compat-arm64-rpi5-cpu");
  assert.ok(compat?.resolved);
  assert.equal(compat.typeLabel, "Hardware compatibility record");
  assert.match(compat.label, /llama\.cpp/);
  assert.match(compat.label, /arm64/);
  assert.match(compat.label, /supported/);
  assert.equal(compat.url, "/hardware");
  db.close();
});

test("ENGRAM-MOD and ENGRAM-ENG records resolve (sample 2); unsafe repo links are rejected", async () => {
  const db = engramDb();
  seedEngram(db);
  const refs = extractReferences(SAMPLE_NEUTRINO);
  const extra = ["ENGRAM-MOD-no-hf-model", "ENGRAM-MOD-evil-hf-model", "ENGRAM-ENG-evil-engine", "ENGRAM-ENG-bare-engine"];
  const resolved = await resolveReferences(db.asD1(), NEUTRINO_STORY, [...refs, ...extra]);

  const mod = resolved.get("ENGRAM-MOD-neutrino-2-26b-detta");
  assert.ok(mod?.resolved);
  assert.equal(mod.typeLabel, "Model record");
  assert.equal(mod.label, "Neutrino-2 26.4B (DETTA-11x)");
  assert.equal(mod.url, "https://huggingface.co/FermionResearch/neutrino-2-26b-detta");
  assert.equal(mod.date, "2026-12-24");

  const eng = resolved.get("ENGRAM-ENG-detta");
  assert.ok(eng?.resolved);
  assert.equal(eng.typeLabel, "Inference engine record");
  assert.equal(eng.label, "Detta");
  assert.equal(eng.url, "https://github.com/fermion-research/detta");

  // No hf_repo, or a non-https-looking one: fall back to the site's model index, never invent a link.
  assert.equal(resolved.get("ENGRAM-MOD-no-hf-model")?.url, "/models");
  assert.equal(resolved.get("ENGRAM-MOD-evil-hf-model")?.url, "/models");
  // javascript: in repo_url is rejected outright.
  assert.equal(resolved.get("ENGRAM-ENG-evil-engine")?.url, null);
  assert.equal(resolved.get("ENGRAM-ENG-bare-engine")?.url, null);
  db.close();
});

test("missing records and unknown id shapes stay unresolved", async () => {
  const db = engramDb();
  seedEngram(db);
  const resolved = await resolveReferences(db.asD1(), BF60_STORY, [
    "ENGRAM-HW-no-such-card",
    "ENGRAM-XYZ-weird-kind",
    "S9",
  ]);
  for (const token of ["ENGRAM-HW-no-such-card", "ENGRAM-XYZ-weird-kind", "S9"]) {
    const entry = resolved.get(token);
    assert.ok(entry, "the reference still gets listed");
    assert.equal(entry.resolved, false);
    assert.equal(entry.url, null);
    assert.equal(entry.typeLabel, "Internal research note, not publicly available");
  }
  assert.deepEqual(extractReferences("An [ENGRAM-] id and `ENGRAM-HW-` code span."), [], "malformed tokens are not references at all");
  db.close();
});

test("a story without a usable primary URL leaves S1 unresolved", async () => {
  const db = engramDb();
  seedEngram(db);
  const resolved = await resolveReferences(db.asD1(), { id: 3, primarySourceUrl: "javascript:alert(1)" }, ["S1"]);
  assert.equal(resolved.get("S1")?.resolved, false);
  const missing = await resolveReferences(db.asD1(), { id: 4, primarySourceUrl: null }, ["S1"]);
  assert.equal(missing.get("S1")?.resolved, false);
  db.close();
});

test("missing Engram tables: resolution degrades to all-unresolved without throwing", async () => {
  const db = engramDb(false);
  const resolved = await resolveReferences(db.asD1(), BF60_STORY, extractReferences(SAMPLE_NEUTRINO));
  assert.ok(resolved.size > 1);
  for (const entry of resolved.values()) {
    if (entry.token.startsWith("ENGRAM-")) {
      assert.equal(entry.resolved, false, `${entry.token} stays unresolved`);
      assert.equal(entry.typeLabel, "Internal research note, not publicly available");
    }
  }
  assert.equal(resolved.get("S1")?.resolved, true, "S1 does not depend on the Engram tables");
  db.close();
});

test("reference look-ups are parameterised and batched under D1 limits", async () => {
  const db = engramDb();
  const hardware = db.sqlite.prepare(
    `INSERT INTO hardware_profiles (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, updated_at)
     VALUES (?, ?, ?, 'Test Vendor', 'test-arch', 16, 300, '2026-12-23 06:13:22')`,
  );
  const refs: string[] = [];
  for (let i = 0; i < 70; i += 1) {
    hardware.run(`hw-cap-${i}`, `hw-cap-${i}`, `Test Card ${i}`);
    refs.push(`ENGRAM-HW-hw-cap-${i}`);
  }
  const resolved = await resolveReferences(db.asD1(), BF60_STORY, refs);
  for (const [index, token] of refs.entries()) {
    if (index < MAX_DOSSIER_REFERENCES) assert.equal(resolved.get(token)?.resolved, true, `${token} resolves`);
    else assert.equal(resolved.get(token)?.resolved, false, `${token} exceeds the budget and stays unresolved`);
  }
  const lookups = db.statementLog.filter((entry) => entry.sql.includes("WHERE slug IN"));
  assert.ok(lookups.length >= 2, "the 60-reference budget is issued in batches");
  for (const entry of lookups) assert.ok(entry.parameterCount <= 60, `bound parameters stay bounded (${entry.parameterCount})`);
  assert.ok(db.statementLog.every((entry) => entry.parameterCount <= 100), "no statement exceeds D1's limit");
  db.close();
});

test("renderDossier keeps the original wording for both real samples (only heading/bold markers are dropped)", async () => {
  const db = engramDb();
  seedEngram(db);

  for (const [md, story] of [[SAMPLE_BF60, BF60_STORY], [SAMPLE_NEUTRINO, NEUTRINO_STORY]] as const) {
    const refs = extractReferences(md);
    const resolved = await resolveReferences(db.asD1(), story, refs);
    const blocks = renderDossier(md, resolved);
    assert.equal(joinBlocks(blocks), stripMarkers(md), "rejoining segments reproduces the dossier text");

    const headings = blocks.filter((block) => block.kind === "heading");
    assert.ok(headings.length >= 4, "section headings become heading blocks");
    assert.equal(headings[0]?.level, 2);
    assert.equal(headings[0]?.segments.map((segment) => segment.kind === "text" ? segment.text : "").join(""), "Evidence and credibility");

    const bolds = blocks.flatMap((block) => block.segments).filter((segment) => segment.kind === "bold");
    assert.ok(bolds.length >= 8, "the bold question stems become bold segments");

    const refs2 = blocks.flatMap((block) => block.segments).filter((segment) => segment.kind === "reference");
    assert.ok(refs2.length > 0);
    for (const segment of refs2) {
      assert.equal(segment.resolved, resolved.get(segment.token)?.resolved === true);
    }
  }
  db.close();
});

test("HTML in the dossier stays inert plain text — the module never builds HTML", () => {
  const md = '## Danger\n\n<script>alert("x")</script> **bold** [S1] <img src=x onerror=alert(1)>';
  const resolved = new Map<string, ResolvedReference>();
  const blocks = renderDossier(md, resolved);
  const texts = blocks.flatMap((block) => block.segments).filter((segment) => segment.kind === "text");
  const allText = texts.map((segment) => (segment.kind === "text" ? segment.text : "")).join("");
  assert.ok(allText.includes('<script>alert("x")</script>'), "the tag survives verbatim inside a text segment");
  assert.ok(allText.includes("<img src=x onerror=alert(1)>"));
  // No segment kind carries markup of its own; the page escapes text with normal Astro output.
  for (const block of blocks) {
    for (const segment of block.segments) {
      assert.ok(["text", "bold", "reference"].includes(segment.kind));
    }
  }
  assert.ok(!(blocks instanceof String) && typeof blocks !== "string");
});

test("resolved reference segments link inline only when the entry resolved", () => {
  const entries = new Map<string, ResolvedReference>();
  entries.set("S1", { token: "S1", resolved: true, typeLabel: "Story source (primary)", label: "https://example.org/a", url: "https://example.org/a", date: null });
  const blocks = renderDossier("See [S1] and [S2] and `ENGRAM-HW-x`.", entries);
  const segments = blocks[0].segments;
  const reference = segments.find((segment) => segment.kind === "reference");
  assert.ok(reference && reference.kind === "reference" && reference.resolved);
  const unresolvedOnes = segments.filter((segment) => segment.kind === "reference" && !segment.resolved);
  assert.equal(unresolvedOnes.length, 2, "S2 and the unknown hardware record stay unresolved");
  // Delimiters stay as literal text so nothing in the dossier disappears.
  assert.equal(joinBlocks(blocks), "See [S1] and [S2] and `ENGRAM-HW-x`.");
});
