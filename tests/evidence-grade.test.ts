import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySource,
  evidenceStatusForSourceClass,
  gradeEvidence,
  organisationForSource,
} from "../src/lib/server/evidence-grade";
import { sourceProfileForUrl } from "../src/lib/server/knowledge-import";

function statusFor(sources: string[], currentStatus = "provisionally_supported"): string {
  return gradeEvidence(sources.map((url) => classifySource(url, { isCanonical: true })), currentStatus).status;
}

test("claimant-only sources grade vendor_reported, including company blogs, arXiv and Fermion Research", () => {
  for (const url of [
    "https://blog.google/technology/ai/gemini-update/",
    "https://blogs.nvidia.com/blog/blackwell-update/",
    "https://www.together.ai/blog/new-model",
    "https://arxiv.org/abs/2401.12345",
    "https://fermionresearch.com/news/update",
  ]) {
    assert.equal(statusFor([url]), "vendor_reported", url);
  }
});

test("one independent organisation alongside a claimant gives provisionally_supported", () => {
  assert.equal(statusFor([
    "https://arxiv.org/abs/2401.12345",
    "https://www.reuters.com/technology/example",
  ]), "provisionally_supported");
  assert.equal(statusFor(["https://www.reuters.com/technology/example"]), "provisionally_supported");
});

test("multiple hosts owned by one company count as one organisation", () => {
  const google = classifySource("https://blog.google/technology/ai/a", { isCanonical: true });
  const research = classifySource("https://research.google/blog/b", { isCanonical: true });
  const deepmind = classifySource("https://deepmind.google/discover/blog/c", { isCanonical: true });
  assert.equal(google.organisation, "google");
  assert.equal(research.organisation, "google");
  assert.equal(deepmind.organisation, "google");
  assert.equal(organisationForSource("https://consumer.google.com/x"), "google");
  assert.equal(gradeEvidence([google, research, deepmind], "provisionally_supported").status, "vendor_reported");

  assert.equal(organisationForSource("https://developer.nvidia.com/blog/a"), "nvidia");
  assert.equal(organisationForSource("https://nvidianews.nvidia.com/news/b"), "nvidia");
});

test("GitHub and Hugging Face owners are organisations mapped to known companies when possible", () => {
  assert.equal(organisationForSource("https://github.com/openai/openai-agents-python"), "openai");
  assert.equal(organisationForSource("https://github.com/example-owner/repo"), "gh:example-owner");
  assert.equal(organisationForSource("https://huggingface.co/meta-llama/Llama-Example"), "meta");
  assert.equal(organisationForSource("https://huggingface.co/example-owner/model-card"), "hf:example-owner");
});

test("relay sources grade community_reported and never raise a grade", () => {
  for (const url of [
    "https://blog.bytebytego.com/p/example",
    "https://mcp.liqiwa.com/servers/example",
    "https://www.producthunt.com/posts/example",
  ]) {
    assert.equal(statusFor([url]), "community_reported", url);
  }
  const claimantAndRelays = [
    "https://blog.google/technology/ai/gemini-update/",
    "https://blog.bytebytego.com/p/example",
    "https://mcp.liqiwa.com/servers/example",
    "https://www.producthunt.com/posts/example",
    "https://news.ycombinator.com/item?id=1",
    "https://www.reddit.com/r/LocalLLaMA/comments/1/example",
  ];
  assert.equal(statusFor(claimantAndRelays), "vendor_reported");
  assert.equal(statusFor([
    "https://www.reuters.com/technology/example",
    "https://news.ycombinator.com/item?id=1",
  ]), "provisionally_supported");
});

test("independent counts follow the published thresholds and confirmed needs a claimant source", () => {
  const claimant = "https://blog.google/technology/ai/gemini-update/";
  const press = [
    "https://www.reuters.com/technology/one",
    "https://apnews.com/example-two",
    "https://www.theverge.com/example-three",
  ];
  assert.equal(statusFor(press.slice(0, 2)), "strongly_supported");
  assert.equal(statusFor(press), "strongly_supported");
  assert.equal(statusFor([claimant, ...press]), "confirmed");
  assert.equal(statusFor([claimant, ...press.slice(0, 2)]), "strongly_supported");
});

test("unlisted hosts are never independent and never called a vendor", () => {
  const canonical = classifySource("https://unknown-example.test/post", { isCanonical: true });
  const linked = classifySource("https://unknown-example.test/other", { canonicalHost: "blog.google" });
  assert.equal(canonical.role, "relay");
  assert.equal(linked.role, "relay");
  assert.equal(gradeEvidence([canonical], "provisionally_supported").status, "community_reported");
  assert.equal(gradeEvidence([linked], "provisionally_supported").status, "community_reported");
});

test("disputed, corrected, superseded and outdated grades are preserved", () => {
  for (const status of ["disputed", "corrected", "superseded", "outdated"]) {
    const result = gradeEvidence([
      classifySource("https://blog.google/technology/ai/a", { isCanonical: true }),
      classifySource("https://www.reuters.com/technology/example", { isCanonical: true }),
    ], status);
    assert.equal(result.status, status);
    assert.equal(result.preserved, true);
    assert.equal(result.confidence, null);
  }
});

test("evidenceStatusForSourceClass follows the published source-class mapping", () => {
  assert.equal(evidenceStatusForSourceClass("vendor_official"), "vendor_reported");
  assert.equal(evidenceStatusForSourceClass("primary_research"), "vendor_reported");
  assert.equal(evidenceStatusForSourceClass("primary_technical"), "vendor_reported");
  assert.equal(evidenceStatusForSourceClass("independent_press"), "provisionally_supported");
  assert.equal(evidenceStatusForSourceClass("community_reported"), "community_reported");
  assert.equal(evidenceStatusForSourceClass("external_source"), "unverified");
});

test("ByteByteGo and MCP Radar resolve to the community/relay source class for new imports", () => {
  for (const url of [
    "https://blog.bytebytego.com/p/example",
    "https://mcp.liqiwa.com/servers/example",
    "https://www.producthunt.com/posts/example",
  ]) {
    const profile = sourceProfileForUrl(url);
    assert.equal(profile.sourceClass, "community_reported", url);
    assert.equal(evidenceStatusForSourceClass(profile.sourceClass), "community_reported", url);
  }
  assert.equal(sourceProfileForUrl("https://blog.google/technology/ai/a").sourceClass, "vendor_official");
  assert.equal(sourceProfileForUrl("https://arxiv.org/abs/2401.12345").sourceClass, "primary_research");
});

test("listed news sites count as independent reporting, not as the vendor", () => {
  for (const url of ["https://www.macrumors.com/a", "https://www.ibtimes.co.uk/a", "https://spectrum.ieee.org/a"]) {
    assert.equal(gradeEvidence([classifySource(url, { isCanonical: true })]).status, "provisionally_supported", url);
  }
});
