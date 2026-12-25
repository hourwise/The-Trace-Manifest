# The Trace Manifest

Live at **https://thetracemanifest.com**

<!-- pcgsoft:overview:start -->
The Trace Manifest is an AI news and reference site for people who run AI
themselves. It tracks what changed, how credible the claims are and what is
worth using, with the sources attached to every item.

What is live today:

- **Stories and briefings** — collected automatically, assessed by local AI
  models, and published only after a person approves them. Each story carries one
  evidence status, from vendor reported to confirmed.
- **Corrections** — changes to published claims are recorded in a public ledger.
- **Technical library** — a searchable list of software releases, security
  advisories, documentation changes, engineering posts, models and papers. Every
  fact is a word-for-word quote from its source. Records from official sources
  are added automatically; everything else waits for approval.
- **Ask TRACE** — answers questions from the site's own published evidence and
  library, cites what it used, and says so when it does not know.
- **Models, hardware, engines and benchmarks** — catalogue pages and guidance for
  choosing what to run on your own machine, with independent tests kept apart
  from vendor claims.
- **For software and AI agents** — RSS feeds, a JSON story feed, a JSON library
  search and an `llms.txt` guide.

Built with Astro, TypeScript, Cloudflare Pages and Workers, and D1.
<!-- pcgsoft:overview:end -->

<!-- pcgsoft:status-notes:start -->
**Status: live and in active development.** The public site, technical library
and Ask TRACE are open to everyone; Ask TRACE has a daily question limit. New
material is collected every night, and an editor decides which stories appear.

**Not built yet, and not to be described as available:**

- buying and setup guides drafted from library records;
- engine version numbers filled in automatically from release records.
<!-- pcgsoft:status-notes:end -->

## How it works

1. **Collect.** `local/acquisition` reads news feeds and technical sources each
   night on the operator's own machine.
2. **Assess.** Local models summarise items, extract claims and check that each
   quote appears in the source.
3. **Review.** Stories, papers, models and independent posts go to the admin desk
   for a decision.
4. **Publish.** The site serves approved stories and library records from D1.

Admin pages sit behind Cloudflare Access with separate reader and publisher
roles. Imports are signed and protected against replay, and changes are audited.

## Local setup

```text
npm ci
npm run typecheck
npm test
npm run test:migrations
npm run test:security
npm run build
```

Copy `.dev.vars.example` to `.dev.vars` and replace every placeholder. Never
commit real values.

Database files live in `db/`: start with `db/schema.sql`, then apply the
migrations. Record which ones each environment has, never reapply an
`ALTER TABLE` migration blindly, and take a D1 backup before any production
change.

## Documentation

- [Deployment](DEPLOYMENT.md)
- [Security](SECURITY.md)
- [Testing](TESTING.md)
- [Technical library design](docs/KNOWLEDGE-INTAKE-DESIGN.md)
- [Local collection](local/acquisition/README.md)
- [Operational runbook](docs/operations/runbook.md)
- [Environment variables](docs/configuration/environment-variables.md)
- [Threat model](docs/security/threat-model.md)
- [Architecture decisions](docs/adr/README.md)
- [Roadmap](ROADMAP.md)
