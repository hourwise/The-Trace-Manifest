// STOP-BURN guard for Worker Cron triggers.
//
// TRACE suspended Production scheduled ingestion after the D1 read-amplification
// incident. A plain `wrangler deploy` publishes whatever `[triggers]` declares,
// so a stale configuration could silently restart five schedules. Every Worker
// trigger section must therefore declare an empty `crons` list.
//
// A future canary is an explicit, separately approved change: it edits the
// Worker configuration and this call site together in one reviewed patch. There
// is deliberately no environment variable, flag or escape hatch.

const TRIGGER_HEADER = /^\[((?:env\.[A-Za-z0-9_-]+\.)?triggers)\][^\n]*$/gm;
const NEXT_SECTION = /\n\s*\[/g;
const CRON_LIST = /\bcrons\s*=\s*\[([^\]]*)\]/;

/** Trigger sections in a Worker configuration, with their parsed Cron entries. */
export function cronTriggerSections(config) {
  const sections = [];
  TRIGGER_HEADER.lastIndex = 0;
  let header;
  while ((header = TRIGGER_HEADER.exec(config)) !== null) {
    const bodyStart = header.index + header[0].length;
    NEXT_SECTION.lastIndex = bodyStart;
    const next = NEXT_SECTION.exec(config);
    const body = config.slice(bodyStart, next ? next.index : config.length);
    const list = CRON_LIST.exec(body);
    const crons = list
      ? list[1]
          .replace(/#[^\n]*/g, "")
          .split(",")
          .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean)
      : [];
    sections.push({ section: header[1], hasCronKey: Boolean(list), crons });
  }
  return sections;
}

/** Human-readable failures; empty means every trigger section is dormant. */
export function cronScheduleFailures(config, label = "wrangler.worker.toml") {
  const sections = cronTriggerSections(config);
  const failures = [];
  if (!sections.some(({ section }) => section === "triggers")) {
    failures.push(`${label} must declare an explicit top-level [triggers] crons = [] during STOP-BURN`);
  }
  for (const { section, hasCronKey, crons } of sections) {
    if (!hasCronKey) failures.push(`${label} ${section} does not declare an explicit crons list`);
    if (crons.length > 0) failures.push(`STOP-BURN: ${section} declares Cron schedules in ${label}`);
  }
  return failures;
}
