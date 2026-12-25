import test from "node:test";
import assert from "node:assert/strict";
import { checkDraft, DRAFTING_RULES, DRAFT_RULES } from "../src/lib/server/draft-rules";
import { DeepSeekProvider } from "../src/ai/providers/deepseek";

const GOOD_SUMMARY = "Acme released a 12-billion-parameter open-weight model on Tuesday and says it fits on a single 16 GB graphics card at four-bit quantisation. The company reports 42 tokens per second decode in its own benchmark, but it did not publish the prompt length, test hardware, or independent replication. For people running local AI, the claim matters because a 16 GB card is common, yet buyers should treat the speed as a vendor claim until outside tests confirm it under realistic context lengths.";

test("shared drafting rules cover headlines, summaries, papers and sourcing", () => {
  assert.equal(DRAFT_RULES, DRAFTING_RULES);
  assert.match(DRAFTING_RULES, /110 characters/);
  assert.match(DRAFTING_RULES, /60-120 words/);
  assert.match(DRAFTING_RULES, /"says" or "claims"/);
  assert.match(DRAFTING_RULES, /preprint/);
  assert.match(DRAFTING_RULES, /baseline/);
  assert.match(DRAFTING_RULES, /groundbreaking/);
  assert.match(DRAFTING_RULES, /in the source text/);
  assert.match(DRAFTING_RULES, /pipeline ids/);
});

test("checkDraft accepts a complete plain-English draft", () => {
  assert.deepEqual(checkDraft({
    title: "Acme says its 12B model runs on a 16 GB card",
    summary: GOOD_SUMMARY,
    kind: "news",
  }), []);
});

test("checkDraft reports length, banned openings, pipeline phrases and sentence end problems", () => {
  const tooLong = checkDraft({
    title: "Acme says " + "very ".repeat(25) + "long headline",
    summary: GOOD_SUMMARY,
    kind: "news",
  });
  assert.ok(tooLong.some((problem) => /110/.test(problem)));

  for (const opening of ["Report:", "Article discusses", "Community discussion", "Show HN:"]) {
    const problems = checkDraft({
      title: `${opening} Acme ships a 12B model`,
      summary: GOOD_SUMMARY,
      kind: "news",
    });
    assert.ok(problems.some((problem) => /banned opening/i.test(problem)), opening);
  }

  const short = checkDraft({ title: "Acme ships a 12B model", summary: "Too short.", kind: "news" });
  assert.ok(short.some((problem) => /60-120/.test(problem)));

  const longSummary = checkDraft({
    title: "Acme ships a 12B model",
    summary: Array.from({ length: 130 }, () => "word").join(" ") + ".",
    kind: "news",
  });
  assert.ok(longSummary.some((problem) => /60-120/.test(problem)));

  const missingEnd = checkDraft({
    title: "Acme ships a 12B model",
    summary: GOOD_SUMMARY.replace(/\.$/, ""),
    kind: "news",
  });
  assert.ok(missingEnd.some((problem) => /sentence end/i.test(problem)));

  for (const phrase of ["In the source text, Acme claims a result.", "See claim S1 for details.", "Row ENGRAM-123 says so."]) {
    const problems = checkDraft({
      title: "Acme ships a 12B model",
      summary: `${GOOD_SUMMARY} ${phrase}`,
      kind: "news",
    });
    assert.ok(problems.some((problem) => /pipeline/i.test(problem)), phrase);
  }
});

test("checkDraft rejects hype words in paper drafts", () => {
  const problems = checkDraft({
    title: "A groundbreaking local model claims a new benchmark result",
    summary: GOOD_SUMMARY,
    kind: "paper",
  });
  assert.ok(problems.some((problem) => /groundbreaking/i.test(problem)));
});

test("editorial provider sends shared rules, retries once with listed problems, and never drops the draft", async () => {
  const originalFetch = globalThis.fetch;
  const input = {
    taskType: "editorial",
    instruction: "Draft a news summary of the Acme release.",
    sourceMaterial: [{
      sourceId: "source-1",
      sourceKind: "primary",
      sourceRole: "primary",
      admissionState: "admitted",
      freshnessState: "current",
      independentEvidenceWeight: 1,
      text: "Acme released a 12B open-weight model and says it fits on a 16 GB card.",
      sourceClassification: "vendor_official",
    }],
    maxOutputTokens: 800,
  } as any;
  const provider = new DeepSeekProvider({
    editorialModel: "deepseek-v4-pro",
    deepseekApiKey: "fixture-key",
    requestTimeoutMs: 1_000,
    useOpenRouter: false,
  } as any);
  const badDraft = {
    headline: "Report: Acme ships a model",
    summary: "Too short.",
  };
  const goodDraft = {
    headline: "Acme says its 12B model runs on a 16 GB card",
    summary: GOOD_SUMMARY,
  };

  try {
    let calls = 0;
    const requests: any[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      requests.push(JSON.parse(String(init?.body)));
      const content = calls === 1 ? badDraft : goodDraft;
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(content) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const result = await provider.generateEditorial(input);
    assert.equal(calls, 2);
    assert.ok(requests[0].messages[0].content.includes(DRAFTING_RULES));
    assert.match(requests[1].messages[1].content, /banned opening/i);
    assert.equal(result.output.headline, goodDraft.headline);
    assert.deepEqual(result.output.caveats, []);
  } finally {
    globalThis.fetch = originalFetch;
  }

  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(badDraft) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const result = await provider.generateEditorial(input);
    assert.equal(calls, 2, "only one retry is allowed");
    assert.equal(result.output.headline, badDraft.headline);
    assert.ok(result.output.caveats.some((caveat) => /Draft check:/i.test(caveat)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
