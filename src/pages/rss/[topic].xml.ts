import type { APIContext } from "astro";
import {
  buildFeedResponse,
  correctionFeedItem,
  getFeedCorrections,
  getFeedStories,
  storyFeedItem,
  TOPIC_FEEDS,
  type FeedCorrection,
  type FeedStory,
} from "../../lib/server/rss-feed";

export const prerender = false;

const TOPIC_DESCRIPTIONS: Record<string, string> = {
  models: "Evidence-linked model releases, benchmarks and open-model news — every claim graded and sourced.",
  hardware: "GPU, rig and local-AI hardware intelligence — what changed, what it costs, what to actually buy.",
  engines: "Local inference engine news: llama.cpp, Ollama and friends — performance, quantisation and runtime changes.",
  security: "AI security advisories, vulnerabilities and incidents, with evidence status made explicit.",
  research: "AI and local-AI research worth knowing about, graded by how solid the evidence is.",
};

const TOPIC_TITLES: Record<string, string> = {
  models: "Models",
  hardware: "Hardware",
  engines: "Engines",
  security: "Security",
  research: "Research",
};

export async function GET(context: APIContext) {
  const slug = (context.params.topic ?? "").toLowerCase();

  // Corrections ledger: permanent IDs, what was corrected, and dates, so
  // agents can self-correct. A valid (empty) channel is returned when no
  // corrections exist yet.
  if (slug === "corrections") {
    let corrections: FeedCorrection[] = [];
    try {
      corrections = await getFeedCorrections(context.locals.runtime.env.DB, 50);
    } catch {
      console.error(JSON.stringify({ message: "Corrections RSS query failed" }));
    }
    return buildFeedResponse({
      title: "The Trace Manifest — Corrections",
      description:
        "Public corrections ledger. Each entry has a permanent ID, what was previously stated, what it was corrected to, why, and when.",
      selfPath: "/rss/corrections.xml",
      items: corrections.map(correctionFeedItem),
    });
  }

  const matcher = TOPIC_FEEDS[slug];
  if (!matcher) return new Response("Not found", { status: 404 });

  let stories: FeedStory[] = [];
  try {
    stories = await getFeedStories(context.locals.runtime.env.DB, { topic: matcher, limit: 30 });
  } catch {
    console.error(JSON.stringify({ message: `RSS topic query failed: ${slug}` }));
  }

  const title = `The Trace Manifest — ${TOPIC_TITLES[slug]}`;
  return buildFeedResponse({
    title,
    description: TOPIC_DESCRIPTIONS[slug] ?? `Published ${slug} stories from The Trace Manifest.`,
    selfPath: `/rss/${slug}.xml`,
    items: stories.map(storyFeedItem),
  });
}
