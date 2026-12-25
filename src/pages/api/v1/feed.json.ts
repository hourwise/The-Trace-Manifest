import type { APIContext } from "astro";
import {
  EXTRA_JSON_TOPICS,
  getFeedCorrections,
  getFeedStories,
  SITE_ORIGIN,
  SITE_URL,
  storyUrl,
  correctionUrl,
  TOPIC_FEEDS,
  type FeedCorrection,
  type FeedStory,
  type TopicMatcher,
} from "../../../lib/server/rss-feed";

export const prerender = false;

const JSON_TOPIC_MATCHERS: Record<string, TopicMatcher> = {
  models: TOPIC_FEEDS.models,
  hardware: TOPIC_FEEDS.hardware,
  engines: TOPIC_FEEDS.engines,
  security: TOPIC_FEEDS.security,
  research: TOPIC_FEEDS.research,
  agents: EXTRA_JSON_TOPICS.agents,
  policy: EXTRA_JSON_TOPICS.policy,
};

const TOPIC_NAMES = ["models", "hardware", "engines", "security", "research", "agents", "policy"];

const FEED_URLS = {
  daily: `${SITE_ORIGIN}/rss/daily.xml`,
  models: `${SITE_ORIGIN}/rss/models.xml`,
  hardware: `${SITE_ORIGIN}/rss/hardware.xml`,
  engines: `${SITE_ORIGIN}/rss/engines.xml`,
  security: `${SITE_ORIGIN}/rss/security.xml`,
  research: `${SITE_ORIGIN}/rss/research.xml`,
  corrections: `${SITE_ORIGIN}/rss/corrections.xml`,
  llms_txt: `${SITE_ORIGIN}/llms.txt`,
  json_feed: `${SITE_ORIGIN}/api/v1/feed.json`,
};

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
};

function jsonError(message: string, status: number): Response {
  return new Response(
    JSON.stringify({ error: message, docs: `${SITE_ORIGIN}/llms.txt` }),
    { status, headers: JSON_HEADERS },
  );
}

interface AgentItem {
  id: number;
  slug: string;
  url: string;
  title: string;
  summary: string | null;
  topic: string | null;
  evidence_status: string;
  source_class: string | null;
  primary_source_url: string | null;
  published_at: string | null;
  updated_at: string | null;
}

function toAgentItem(story: FeedStory): AgentItem {
  return {
    id: story.id,
    slug: story.slug,
    url: storyUrl(story),
    title: story.headline,
    summary: story.summary,
    topic: story.topic,
    evidence_status: story.evidenceStatus,
    source_class: story.sourceClass,
    primary_source_url: story.primarySourceUrl ?? story.canonicalUrl,
    published_at: story.publishedAt,
    updated_at: story.updatedAt,
  };
}

function toAgentCorrection(correction: FeedCorrection) {
  return {
    id: correction.id,
    correction_type: correction.correctionType,
    previous_statement: correction.previousStatement,
    updated_statement: correction.updatedStatement,
    reason: correction.reason,
    impact: correction.impact,
    evidence_url: correction.evidenceUrl,
    story_url: correction.storySlug ? correctionUrl(correction) : `${SITE_ORIGIN}/corrections`,
    corrected_at: correction.correctedAt,
  };
}

export async function GET(context: APIContext) {
  const params = context.url.searchParams;

  const topicParam = params.get("topic");
  let matcher: TopicMatcher | undefined;
  if (topicParam !== null && topicParam !== "") {
    const key = topicParam.toLowerCase();
    matcher = JSON_TOPIC_MATCHERS[key];
    if (!matcher) {
      return jsonError(`Unknown topic "${topicParam}". Allowed: ${TOPIC_NAMES.join(", ")}.`, 400);
    }
  }

  const limitParam = params.get("limit");
  let limit = 50;
  if (limitParam !== null && limitParam !== "") {
    const parsed = Number.parseInt(limitParam, 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return jsonError("limit must be a positive integer (max 100).", 400);
    }
    limit = Math.min(parsed, 100);
  }

  let stories: FeedStory[] = [];
  let corrections: FeedCorrection[] = [];
  try {
    stories = await getFeedStories(context.locals.runtime.env.DB, { topic: matcher, limit });
  } catch {
    console.error(JSON.stringify({ message: "agent feed story query failed" }));
  }
  try {
    corrections = await getFeedCorrections(context.locals.runtime.env.DB, 10);
  } catch {
    console.error(JSON.stringify({ message: "agent feed corrections query failed" }));
  }

  const payload = {
    version: "2.0",
    site: SITE_URL,
    strapline: "Bring your own agent. We'll provide the evidence.",
    generated_at: new Date().toISOString(),
    params: {
      topic: topicParam && topicParam !== "" ? topicParam.toLowerCase() : null,
      limit,
      allowed_topics: TOPIC_NAMES,
    },
    feeds: FEED_URLS,
    items: stories.map(toAgentItem),
    recent_corrections: corrections.map(toAgentCorrection),
  };

  return new Response(JSON.stringify(payload, null, 2), { status: 200, headers: JSON_HEADERS });
}
