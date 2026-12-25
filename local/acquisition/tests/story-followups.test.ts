import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyFollowUp,
  extractModelNames,
  independentTestSignals,
  isOwnMaterialSource,
  modelKeyOverlap,
  sameOrganisation,
} from "../story-followups.ts";

test("model extraction normalises punctuation and case but keeps exact versions and qualifiers", () => {
  const keys = (text: string, url?: string) => extractModelNames(text, url).map((entry) => entry.key);

  assert.ok(keys("Neutrino-2").includes("neutrino 2"));
  assert.ok(!keys("Neutrino-2").includes(keys("Neutrino-1")[0]));
  assert.ok(modelKeyOverlap(extractModelNames("Neutrino-2"), extractModelNames("Neutrino-1")).keys.length === 0);

  assert.ok(modelKeyOverlap(extractModelNames("Qwen 3.8"), extractModelNames("Qwen 3.5")).keys.length === 0);
  assert.ok(modelKeyOverlap(extractModelNames("Gemini 3.5 Flash Lite"), extractModelNames("Gemini 3.5 Flash")).keys.length === 0);
  assert.ok(modelKeyOverlap(extractModelNames("Gemini 3.5 Flash"), extractModelNames("Gemini 3.5 Flash Cyber")).keys.length === 0);

  const deepSeekA = extractModelNames("DeepSeek-v4.1-Flash");
  const deepSeekB = extractModelNames("deepseek v4.1 flash");
  assert.deepEqual(deepSeekA.map((entry) => entry.key), ["deepseek 4.1 flash"]);
  assert.deepEqual(modelKeyOverlap(deepSeekA, deepSeekB).keys, ["deepseek 4.1 flash"]);

  assert.ok(keys("Gemini 3.5 Flash Lite").includes("gemini 3.5 flash lite"));
});

test("Hugging Face and GitHub repository names contribute exact model identities", () => {
  assert.ok(extractModelNames("GLM-5.4 Weights Released", "https://huggingface.co/zai-org/GLM-5.4")
    .some((entry) => entry.key === "glm 5.4"));
  assert.ok(extractModelNames("MiniMax-M4: Open-weight model", "https://github.com/MiniMax-AI/MiniMax-M4")
    .some((entry) => entry.key === "minimax 4"));
  assert.ok(extractModelNames("Kimi K3.1 Pro weights", "https://huggingface.co/moonshotai/Kimi-K3.1-Pro")
    .some((entry) => entry.key === "kimi 3.1 pro"));
});

test("same-organisation model cards and repositories are recognised as own material", () => {
  assert.equal(sameOrganisation("https://blog.google/technology/ai/gemini-4-neon/", "https://huggingface.co/google/gemini-4-neon"), true);
  assert.equal(sameOrganisation("https://z.ai/blog/glm-5.4", "https://huggingface.co/zai-org/GLM-5.4"), true);
  assert.equal(sameOrganisation("https://blog.google/technology/ai/gemini-4-neon/", "https://huggingface.co/example-user/gemini-4-neon"), false);
  assert.equal(isOwnMaterialSource("https://huggingface.co/google/gemini-4-neon"), true);
  assert.equal(isOwnMaterialSource("https://github.com/google/gemini-4-neon"), true);
  assert.equal(isOwnMaterialSource("https://docs.databricks.com/aws/en/release-notes/x"), true);
  assert.equal(isOwnMaterialSource("https://blog.google/technology/ai/gemini-4-neon/"), false);
});

test("classifies own material, independent tests, same event, follow-up news and related candidates", () => {
  const model = ["Gemini 4 Neon"];
  const own = classifyFollowUp({
    storyTitle: "Google Introduces Gemini 4 Neon",
    itemTitle: "Gemini 4 Neon model card",
    matchedModels: model,
    sameOrganisation: true,
    ownMaterialKind: true,
  });
  assert.equal(own.type, "own_material");
  assert.equal(own.autoLinked, true);

  const signals = independentTestSignals("Gemini 4 Neon on one RTX 4090 with 4-bit quantization runs at 120 tok/s");
  assert.equal(signals.hardware.length > 0, true);
  assert.equal(signals.settings.length > 0, true);
  assert.equal(signals.numbers.length > 0, true);
  assert.equal(signals.isIndependentTest, true);

  const independent = classifyFollowUp({
    storyTitle: "Google Introduces Gemini 4 Neon",
    itemTitle: "Gemini 4 Neon on one RTX 4090 with 4-bit quantization runs at 120 tok/s",
    matchedModels: model,
    independentSignals: signals,
  });
  assert.equal(independent.type, "independent_test");
  assert.equal(independent.autoLinked, false);

  const sameEvent = classifyFollowUp({
    storyTitle: "Google Introduces Gemini 4 Neon",
    itemTitle: "Gemini 4 Neon tops Models Engineering Index",
    matchedModels: model,
    strictTitle: true,
  });
  assert.equal(sameEvent.type, "same_event");
  assert.equal(sameEvent.autoLinked, true);

  const followUp = classifyFollowUp({
    storyTitle: "Google Introduces Gemini 4 Neon",
    itemTitle: "Availability window expanded for Gemini 4 Neon",
    storyDate: "2026-12-20T00:00:00Z",
    itemDate: "2026-12-22T00:00:00Z",
    matchedModels: model,
  });
  assert.equal(followUp.type, "follow_up_news");

  const related = classifyFollowUp({
    storyTitle: "Google Introduces Gemini 4 Neon",
    itemTitle: "An essay about model names",
    matchedModels: model,
    storyDate: "2026-12-22T00:00:00Z",
    itemDate: "2026-12-20T00:00:00Z",
  });
  assert.equal(related.type, "related");
});
