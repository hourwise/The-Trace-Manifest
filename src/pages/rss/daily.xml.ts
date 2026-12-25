import type { APIContext } from "astro";
import {
  buildFeedResponse,
  capResearchItems,
  getFeedStories,
  storyFeedItem,
} from "../../lib/server/rss-feed";

export const prerender = false;

export async function GET(context: APIContext) {
  let stories: Awaited<ReturnType<typeof getFeedStories>> = [];
  try {
    // Over-fetch so the research mix does not make the 20-item feed short.
    stories = await getFeedStories(context.locals.runtime.env.DB, { limit: 100 });
  } catch {
    console.error(JSON.stringify({ message: "RSS feed query failed" }));
  }

  return buildFeedResponse({
    title: "The Trace Manifest",
    description:
      "Evidence-linked AI intelligence. What changed, what is credible, what is disputed, and what people should actually use.",
    selfPath: "/rss/daily.xml",
    items: capResearchItems(stories, 20).map(storyFeedItem),
  });
}
