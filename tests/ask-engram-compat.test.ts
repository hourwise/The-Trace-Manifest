import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  answerFromEngramMatrix,
  GPU_ALIASES,
  parseHardwareEngramIntent,
} from "../src/lib/server/ask-engram";
import {
  allowedEngineSlugs,
  detectVendor,
  hardwareSupportsModelFormat,
  type CompatibilityRow,
  modelFileHint,
} from "../src/lib/server/hardware-compat";
import type { HardwareLike, HardwareRecommendation } from "../src/lib/server/hardware-estimator";

// @ts-ignore -- executable .mjs exports are exercised by tsx test runner
const seedModule: any = await import("../scripts/seed-engram.mjs");
const SEED = JSON.parse(readFileSync("local/acquisition/engram-seed.json", "utf8"));
const RELATIONS = JSON.parse(readFileSync("local/acquisition/engram-relations-seed.json", "utf8"));
const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");
const MIGRATION_0084 = readFileSync("db/migration-0084-engram-relations-and-platforms.sql", "utf8");
const MIGRATION_0092 = readFileSync("db/migration-0092-multigpu-engines.sql", "utf8");

const COMPAT_ROWS = (RELATIONS.engine_hardware_compatibility ?? []) as CompatibilityRow[];

function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0083);
  db.sqlite.exec(MIGRATION_0084);
  db.sqlite.exec(MIGRATION_0092);
  db.sqlite.exec(seedModule.generateSeedSql(SEED));
  for (const table of ["cpu_platforms", "os_profiles", "engine_hardware_compatibility", "creative_workflow_profiles"]) {
    for (const row of RELATIONS[table] ?? []) {
      const columns = Object.keys(row);
      const statement = `INSERT OR REPLACE INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
      db.sqlite.prepare(statement).run(...columns.map((column) => {
        const value = row[column];
        return value === null || value === undefined ? null : typeof value === "object" ? JSON.stringify(value) : value;
      }));
    }
  }
  return db;
}

function compact(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function parseCommandContext(command: string): number | null {
  const long = command.match(/--(?:ctx-size|max-model-len|max-seq-len)(?:=|\s+)(\d+)/i);
  if (long) return Number(long[1]);
  const short = command.match(/(?:^|\s)-c\s+(\d+)(?=\s|$)/);
  return short ? Number(short[1]) : null;
}

const VALID_STATES = new Set(["verified", "documented_fallback", "experimental", "unknown"]);

function assertNoUnsupportedFormat(answer: Awaited<ReturnType<typeof answerFromEngramMatrix>>, hardware: HardwareLike): void {
  const arch = String(hardware.arch ?? "unknown");
  const notes = String(hardware.notes ?? "").toUpperCase();
  for (const rec of [...(answer?.recommendations ?? []), ...(answer?.conditionalRecommendations ?? [])]) {
    const quant = String(rec.quantFormat ?? "").toUpperCase();
    if (quant.includes("NVFP4")) {
      assert.ok(
        /^sm_(?:10\d|11\d|12\d)$/i.test(arch) || notes.includes("NVFP4"),
        `${rec.displayName}: NVFP4 is not supported by ${arch || "unknown architecture"}`,
      );
    }
    if (quant.startsWith("FP8")) {
      assert.ok(
        hardwareSupportsModelFormat(hardware, rec.variant, arch, COMPAT_ROWS),
        `${rec.displayName}: FP8 is not supported by ${arch || "unknown architecture"}`,
      );
    }
    assert.ok(
      hardwareSupportsModelFormat(hardware, rec.variant, arch, COMPAT_ROWS),
      `${rec.displayName}: ${quant} format contradicts hardware capability for ${arch}`,
    );
  }
}

function assertRecommendationInvariants(
  answer: NonNullable<Awaited<ReturnType<typeof answerFromEngramMatrix>>>,
  context: string,
): void {
  assert.equal(answer.mode, "deterministic_engram");
  const main = answer.recommendations ?? [];
  const conditional = answer.conditionalRecommendations ?? [];
  for (const rec of [...main, ...conditional]) {
    assert.ok(VALID_STATES.has(String(rec.state)), `${context}: invalid state ${String(rec.state)}`);
    assert.equal(rec.state, rec.compatibilityState, `${context}: state aliases disagree`);
    assert.equal(rec.contextTokens, rec.estimate.contextTokens, `${context}: recipe/estimate context mismatch`);
    assert.equal(rec.estimate.contextTokens, rec.contextTokens, `${context}: estimate context mismatch`);
    if (rec.state === "unknown") {
      assert.equal(rec.recipe ?? null, null, `${context}: unknown route must not get a supported/verified recipe`);
    }
    if (rec.recipe) {
      assert.equal(rec.recipe.contextTokens, rec.contextTokens, `${context}: recipe context differs from estimate context`);
      assert.equal(rec.recipe.state, rec.state, `${context}: recipe state differs from recommendation state`);
      if (rec.state === "unknown") assert.doesNotMatch(rec.recipe.label, /supported|verified/i);
      const commandContext = parseCommandContext(rec.recipe.command);
      if (commandContext !== null) {
        assert.equal(commandContext, rec.contextTokens, `${context}: launch command context differs from estimate context`);
      }
    }
    const quant = String(rec.quantFormat ?? "").toLowerCase();
    if (quant === "candidate") assert.fail(`${context}: candidate quant must never be shown`);
  }
  const states = main.map((rec) => rec.state);
  const firstUnknown = states.indexOf("unknown");
  if (firstUnknown !== -1) {
    assert.ok(states.slice(firstUnknown).every((state) => state === "unknown"), `${context}: unknown must follow confirmed recommendations`);
  }
  if (answer.hardware) {
    assertNoUnsupportedFormat(answer, answer.hardware);
    const arch = String(answer.hardware.arch ?? "unknown");
    const allowed = allowedEngineSlugs(answer.hardware, arch, COMPAT_ROWS);
    for (const rec of [...main, ...conditional]) {
      assert.ok(
        [...allowed].some((slug) => compact(slug) === compact(String(rec.engineSlug ?? ""))),
        `${context}: engine ${rec.engineSlug} is not compatible with ${arch}`,
      );
    }
  }
}

async function ask(db: SQLiteD1, question: string) {
  return answerFromEngramMatrix(db.asD1(), question);
}

test("RTX 3060 12GB without OS or RAM never recommends NVFP4 or offload as a main pick", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RTX 3060 12GB?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "RTX 3060 no OS/RAM");
    assert.equal(answer.hardwareContext.os, null);
    assert.equal(answer.hardwareContext.systemRamGib, null);
    assert.ok(answer.missingPrerequisites.some((item) => item.field === "os"));
    assert.ok(answer.missingPrerequisites.some((item) => item.field === "ram"));
    assert.ok(answer.recommendations.length > 0);
    assert.ok(answer.recommendations.every((rec) => String(rec.quantFormat).toUpperCase() !== "NVFP4"));
    assert.ok(answer.recommendations.every((rec) => !/^FP8/i.test(String(rec.quantFormat))));
    assert.ok(answer.recommendations.every((rec) => rec.fit === "full_vram"), "offload cannot be a main pick without RAM");
    assert.ok((answer.conditionalRecommendations ?? []).length > 0, "offload should still be offered conditionally");
    for (const offer of answer.conditionalRecommendations ?? []) {
      assert.equal(offer.fit, "moe_ram_offload");
      assert.equal(offer.conditional, true);
      assert.equal(offer.mainPick, false);
      assert.ok((offer.requiredSystemRamGib ?? 0) >= 8);
      assert.equal(offer.recipe ?? null, null, "conditional offer is not yet a valid main recipe");
    }
    assert.match(answer.answer, /if you have \d+ GB of RAM/i);
    assert.match(answer.answer, /for Linux/i);
    assert.ok(answer.recommendations.every((rec) => rec.state !== "verified"), "unknown OS cannot be verified for the user");
    const withRecipe = answer.recommendations.find((rec) => rec.recipe);
    assert.ok(withRecipe?.recipe);
    assert.equal(withRecipe.recipe.osKnown, false);
    assert.match(withRecipe.recipe.label, /expected to work, not tested by us|experimental/i);
    const forbidden = new Set(["radiance", "vllm-radiance", "brilliance", "mlx", "splash-omlx", "basalt", "basalt-ada", "ninfer", "lapilli", "huawei-cann"]);
    for (const rec of answer.recommendations) {
      assert.ok(!forbidden.has(String(rec.engineSlug)), `RTX 3060 must not use ${rec.engineSlug}`);
    }
  } finally {
    db.close();
  }
});

test("RTX 3060 12GB with Linux and 32GB RAM uses verified routes and matched contexts", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RTX 3060 12GB with Linux and 32GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "RTX 3060 Linux 32GB");
    assert.deepEqual(answer.missingPrerequisites.map((item) => item.field).filter((field) => field === "os" || field === "ram"), []);
    assert.ok(answer.recommendations.some((rec) => rec.state === "verified"));
    assert.ok(answer.recommendations.some((rec) => rec.fit === "moe_ram_offload"), "known RAM permits an offload pick");
    assert.ok((answer.conditionalRecommendations ?? []).length === 0);
    assert.ok(answer.recommendations.every((rec) => String(rec.quantFormat).toUpperCase() !== "NVFP4"));
    assert.ok(answer.recommendations.every((rec) => !/^FP8/i.test(String(rec.quantFormat))));
    const verifiedWithRecipe = answer.recommendations.find((rec) => rec.state === "verified" && rec.recipe);
    assert.ok(verifiedWithRecipe?.recipe);
    assert.match(verifiedWithRecipe.recipe.label, /verified/i);
    assert.equal(verifiedWithRecipe.recipe.osFamily, "linux");
    assert.equal(verifiedWithRecipe.recipe.osKnown, true);
    assert.match(answer.answer, /Launch Recipe \(verified — for Linux/i);
    assert.match(answer.answer, /estimated decode/);
    assert.doesNotMatch(answer.answer, /measured decode/);
  } finally {
    db.close();
  }
});

test("RTX 4060 Ti filters unsupported engines and still allows its verified Ada routes", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RTX 4060 Ti 16GB with Linux and 32GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "RTX 4060 Ti");
    assert.ok(answer.recommendations.length > 0);
    assert.ok(answer.recommendations.every((rec) => String(rec.quantFormat).toUpperCase() !== "NVFP4"));
    const forbidden = new Set(["radiance", "vllm-radiance", "brilliance", "mlx", "basalt", "ninfer", "lapilli", "huawei-cann"]);
    for (const rec of answer.recommendations) {
      assert.ok(!forbidden.has(String(rec.engineSlug)), `RTX 4060 Ti must not use ${rec.engineSlug}`);
    }
    assert.ok(answer.recommendations.some((rec) => rec.state === "verified"));
    for (const rec of answer.recommendations) {
      if (rec.recipe) assert.equal(rec.recipe.contextTokens, rec.estimate.contextTokens);
    }
  } finally {
    db.close();
  }
});

test("RTX 5090 allows NVFP4 only where the Blackwell data says it is supported", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RTX 5090 32GB with Linux and 64GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "RTX 5090");
    const nvfp4 = answer.recommendations.filter((rec) => String(rec.quantFormat).toUpperCase() === "NVFP4");
    assert.ok(nvfp4.length > 0, "Blackwell NVFP4 recommendations should be available");
    for (const rec of nvfp4) {
      assert.equal(rec.state, "verified");
      assert.ok(["vllm", "strata", "basalt", "ninfer", "basalt-ada"].includes(String(rec.engineSlug)));
      assert.ok(rec.recipe);
      assert.equal(rec.recipe.contextTokens, rec.estimate.contextTokens);
    }
    assert.ok(answer.recommendations.every((rec) => !["radiance", "mlx", "huawei-cann", "lapilli"].includes(String(rec.engineSlug))));
  } finally {
    db.close();
  }
});

test("RX 7900 XTX stays on AMD-approved engines and rejects NVIDIA-only formats", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RX 7900 XTX 24GB with Linux and 32GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "RX 7900 XTX");
    const amdEngines = new Set(["llama-cpp", "ik-llama-cpp", "strata", "project-maya", "koboldcpp"]);
    for (const rec of answer.recommendations) {
      assert.ok(amdEngines.has(String(rec.engineSlug)), `RX 7900 XTX must not use ${rec.engineSlug}`);
      assert.ok(!String(rec.quantFormat).toUpperCase().includes("NVFP4"));
      assert.ok(!/^FP8/i.test(String(rec.quantFormat)));
    }
    assert.ok(answer.recommendations.some((rec) => rec.engineSlug === "llama-cpp" && rec.state === "verified"));
  } finally {
    db.close();
  }
});

test("Radeon AI PRO R9700 allows RDNA4 Radiance routes and blocks NVIDIA-only engines", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on a Radeon AI PRO R9700 32GB with Linux and 32GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "R9700");
    const forbidden = new Set(["vllm", "basalt", "basalt-ada", "ninfer", "lapilli", "mlx", "huawei-cann"]);
    for (const rec of answer.recommendations) {
      assert.ok(!forbidden.has(String(rec.engineSlug)), `R9700 must not use ${rec.engineSlug}`);
      assert.ok(!String(rec.quantFormat).toUpperCase().includes("NVFP4"));
    }
    const radiance = answer.recommendations.find((rec) => rec.engineSlug === "radiance");
    assert.ok(radiance, "RDNA4 Radiance route should be present");
    assert.equal(radiance.state, "verified");
    assert.ok(radiance.recipe);
    assert.equal(radiance.recipe.osFamily, "linux");
  } finally {
    db.close();
  }
});

test("Apple M-series uses Metal/MLX routes only and labels the macOS recipe", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an Apple M3 Max 64GB?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "Apple M3 Max");
    const appleEngines = new Set(["llama-cpp", "mlx", "splash-omlx", "koboldcpp", "ollama"]);
    for (const rec of answer.recommendations) {
      assert.ok(appleEngines.has(String(rec.engineSlug)), `Apple must not use ${rec.engineSlug}`);
      assert.ok(!String(rec.quantFormat).toUpperCase().includes("NVFP4"));
      assert.ok(!/^FP8/i.test(String(rec.quantFormat)));
    }
    assert.ok(answer.recommendations.some((rec) => rec.engineSlug === "mlx" && rec.state === "verified"));
    const recipe = answer.recommendations.find((rec) => rec.recipe)?.recipe;
    assert.ok(recipe);
    assert.equal(recipe.osFamily, "macos");
    assert.equal(recipe.osKnown, true);
  } finally {
    db.close();
  }
});

test("an unknown GPU yields only not-confirmed recommendations with no recipe", async () => {
  const db = freshDb();
  try {
    const answer = await ask(db, "What should I run on an RTX 9999 16GB with Linux and 32GB RAM?");
    assert.ok(answer);
    assertRecommendationInvariants(answer, "unknown GPU");
    assert.equal(answer.intent.unknownGpuModel, "RTX 9999");
    assert.ok(answer.recommendations.length > 0);
    for (const rec of answer.recommendations) {
      assert.equal(rec.state, "unknown");
      assert.equal(rec.recipe ?? null, null);
      assert.ok(["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"].includes(String(rec.engineSlug)));
    }
    assert.match(answer.answer, /Not confirmed/i);
    assert.doesNotMatch(answer.answer, /supported \/ verified/i);
  } finally {
    db.close();
  }
});

test("every hardware alias in ask-engram obeys the compatibility rules", async () => {
  const db = freshDb();
  try {
    for (const alias of GPU_ALIASES) {
      const probes = [alias.label, alias.slug.replace(/-/g, " "), alias.keys.join(" ")];
      const question = probes
        .map((probe) => `What should I run on ${probe}?`)
        .find((candidate) => parseHardwareEngramIntent(candidate)?.hardwareSlug === alias.slug);
      assert.ok(question, `alias ${alias.slug} should parse from at least one label/slug probe`);
      const answer = await ask(db, question!);
      if (!answer) continue;
      assertRecommendationInvariants(answer, `alias ${alias.slug}`);
      if (answer.hardware) {
        const arch = String(answer.hardware.arch ?? "unknown");
        const vendor = detectVendor(arch, answer.hardware.vendor);
        assert.ok(["nvidia", "amd", "apple", "intel", "huawei", "cpu", "other", "unknown"].includes(vendor));
        for (const rec of answer.recommendations ?? []) {
          assert.equal(rec.contextTokens, rec.estimate.contextTokens, `${alias.slug}: context mismatch`);
        }
      }
    }
  } finally {
    db.close();
  }
});

test("the recipe names the quant once in the model file", () => {
  assert.equal(modelFileHint({ display_name: "Gemma 4 12B Q4_K_M", quant_format: "Q4_K_M" }), "Gemma-4-12B-Q4_K_M.gguf");
  assert.equal(modelFileHint({ display_name: "Gemma 4 12B", quant_format: "Q4_K_M" }), "Gemma-4-12B-Q4_K_M.gguf");
});
