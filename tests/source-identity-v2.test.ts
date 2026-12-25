import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractHtmlDocument } from "../src/lib/server/source-extraction";
import { captureAdmittedSource, type SourceCaptureError } from "../src/lib/server/source-capture";
import { consumeKnowledgeCaptureBatch } from "../workers/ingestion/knowledge-capture-consumer";
import { admitAndQueueManualCapture } from "../workers/ingestion/knowledge-capture-queue";
import { extractStructuredSource } from "../src/lib/server/source-structured-extraction";
import { createHash } from "node:crypto";
import { captureAdmittedSource as releaseECapture } from "./fixtures/release-e-capture/source-capture";
import { extractHtmlDocument as releaseEExtractHtml } from "./fixtures/release-e-capture/source-extraction";
import {
  hashNormalizedSourceContent,
  hashTransportBody,
  SOURCE_HASH_SEMANTICS_VERSION,
  SOURCE_NORMALIZATION_POLICY_VERSIONS,
} from "../src/lib/server/source-version-identity";
import {
  approveBackfillPlan,
  buildBackfillPlan,
  establishAuthoritativeInventory,
  loadCurrentBackfillInventory,
  verifyPlanHash,
} from "../src/lib/server/knowledge-source-backfill";
import { SQLiteD1 } from "./sqlite-d1";

const BASE_URL = "https://example.test/articles/model-context-protocol";

function htmlIdentity(body: string, canonicalUrl = BASE_URL) {
  return hashNormalizedSourceContent({
    mediaKind: "html",
    body,
    extraction: extractHtmlDocument(body),
    canonicalUrl,
  });
}

function linkFixture(links: string): string {
  return `<html><head><title>Stable evidence</title><meta name="author" content="A. Writer"><meta name="description" content="Stable description"></head><body><article><h1>Stable evidence</h1><p>Article prose remains stable.</p><div>${links}</div></article></body></html>`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

async function sha256(value: string): Promise<string> {
  return hashTransportBody(value);
}

async function canonicalLinkPolicyTests(): Promise<void> {
  assert.equal(SOURCE_HASH_SEMANTICS_VERSION, "normalized_content_v3");
  assert.equal(SOURCE_NORMALIZATION_POLICY_VERSIONS.html, "source-normalized-html-v4");

  const ordered = await htmlIdentity(linkFixture([
    '<a href="https://evidence.test/a">Alpha</a>',
    '<a href="https://evidence.test/b">Beta</a>',
  ].join(" ")));
  const reordered = await htmlIdentity(linkFixture([
    '<a href="https://evidence.test/b">Beta</a>',
    '<a href="https://evidence.test/a">Alpha</a>',
  ].join(" ")));
  assert.equal(ordered.diagnostics.normalizedLinksHash, reordered.diagnostics.normalizedLinksHash);
  assert.equal(ordered.normalizedContentHash, reordered.normalizedContentHash);
  assert.equal(ordered.diagnostics.normalizedMetadataHash, reordered.diagnostics.normalizedMetadataHash);
  assert.equal(ordered.diagnostics.normalizedBlocksHash, reordered.diagnostics.normalizedBlocksHash);
  assert.equal(ordered.diagnostics.normalizedStructureHash, reordered.diagnostics.normalizedStructureHash);

  const duplicateA = await htmlIdentity(linkFixture([
    '<a href="https://evidence.test/a">Alpha</a>',
    '<a href="https://evidence.test/b">Beta</a>',
    '<a href="https://evidence.test/b">Beta</a>',
  ].join(" ")));
  const duplicateB = await htmlIdentity(linkFixture([
    '<a href="https://evidence.test/b">Beta</a>',
    '<a href="https://evidence.test/a">Alpha</a>',
    '<a href="https://evidence.test/b">Beta</a>',
  ].join(" ")));
  assert.equal(duplicateA.diagnostics.normalizedLinksHash, duplicateB.diagnostics.normalizedLinksHash);
  assert.equal(duplicateA.normalizedContentHash, duplicateB.normalizedContentHash);
  assert.equal(duplicateA.diagnostics.linkCount, 3);
  assert.notEqual(ordered.diagnostics.normalizedLinksHash, duplicateA.diagnostics.normalizedLinksHash, "adding a duplicate remains observable");
  assert.notEqual(duplicateA.diagnostics.normalizedLinksHash, ordered.diagnostics.normalizedLinksHash, "removing a duplicate remains observable");

  const canonicalDestination = await htmlIdentity(linkFixture('<a href="HTTPS://Evidence.Test:443/report?b=2&a=1">Source</a>'));
  for (const href of [
    "https://evidence.test/report?a=1&b=2#section",
    "https://evidence.test/report?utm_source=session&b=2&a=1&fbclid=ignored",
    "https://evidence.test/report?b=2&utm_medium=email&a=1#other",
  ]) {
    const variant = await htmlIdentity(linkFixture(`<a href="${href}">Source</a>`));
    assert.equal(variant.normalizedContentHash, canonicalDestination.normalizedContentHash);
    assert.equal(variant.diagnostics.normalizedLinksHash, canonicalDestination.diagnostics.normalizedLinksHash);
  }

  for (const href of [
    "https://evidence.test/other?a=1&b=2",
    "https://evidence.test/report?a=1&c=2",
    "https://evidence.test/report?a=1&b=3",
    "https://other.test/report?a=1&b=2",
  ]) {
    const variant = await htmlIdentity(linkFixture(`<a href="${href}">Source</a>`));
    assert.notEqual(variant.diagnostics.normalizedLinksHash, canonicalDestination.diagnostics.normalizedLinksHash);
  }
  const changedText = await htmlIdentity(linkFixture('<a href="https://evidence.test/report?a=1&b=2">Changed source</a>'));
  assert.notEqual(changedText.diagnostics.normalizedLinksHash, canonicalDestination.diagnostics.normalizedLinksHash);
  assert.equal(changedText.normalizedContentHash, canonicalDestination.normalizedContentHash, "href-only changes do not alter v3 readable-content identity");

  const hrefOnly = await htmlIdentity(linkFixture('<a href="https://evidence.test/different?a=1&b=2">Source</a>'));
  assert.equal(hrefOnly.normalizedContentHash, canonicalDestination.normalizedContentHash, "destination-only changes reuse the content identity");
  assert.notEqual(hrefOnly.diagnostics.normalizedLinksHash, canonicalDestination.diagnostics.normalizedLinksHash, "destination-only changes remain reference-observable");

  const paragraphAnchorA = await htmlIdentity("<article><p>Read <a href=\"/paper-a\">the paper</a>.</p></article>");
  const paragraphAnchorText = await htmlIdentity("<article><p>Read <a href=\"/paper-a\">the specification</a>.</p></article>");
  assert.notEqual(paragraphAnchorA.diagnostics.normalizedBlocksHash, paragraphAnchorText.diagnostics.normalizedBlocksHash, "visible paragraph anchor text remains block evidence");
  assert.notEqual(paragraphAnchorA.normalizedContentHash, paragraphAnchorText.normalizedContentHash, "visible paragraph anchor text changes v3 content identity");
  const paragraphAnchorHref = await htmlIdentity("<article><p>Read <a href=\"/paper-b\">the paper</a>.</p></article>");
  assert.equal(paragraphAnchorA.diagnostics.normalizedBlocksHash, paragraphAnchorHref.diagnostics.normalizedBlocksHash, "href-only paragraph changes preserve block identity");
  assert.equal(paragraphAnchorA.normalizedContentHash, paragraphAnchorHref.normalizedContentHash, "href-only paragraph changes preserve v3 content identity");
  assert.notEqual(paragraphAnchorA.diagnostics.normalizedLinksHash, paragraphAnchorHref.diagnostics.normalizedLinksHash, "href-only paragraph changes remain reference-observable");

  const listAnchorA = await htmlIdentity("<article><ul><li>Read <a href=\"/paper-a\">the paper</a>.</li></ul></article>");
  const listAnchorText = await htmlIdentity("<article><ul><li>Read <a href=\"/paper-a\">the specification</a>.</li></ul></article>");
  assert.notEqual(listAnchorA.normalizedContentHash, listAnchorText.normalizedContentHash, "visible list-item anchor text changes v3 content identity");

  const relative = await htmlIdentity(linkFixture('<a href="../evidence?b=2&a=1#fragment">Relative</a>'));
  const absolute = await htmlIdentity(linkFixture('<a href="https://example.test/evidence?a=1&b=2">Relative</a>'));
  assert.equal(relative.diagnostics.normalizedLinksHash, absolute.diagnostics.normalizedLinksHash);
  const differentRelative = await htmlIdentity(linkFixture('<a href="../different?a=1&b=2">Relative</a>'));
  assert.notEqual(relative.diagnostics.normalizedLinksHash, differentRelative.diagnostics.normalizedLinksHash);
}

function anthropicShapedFixture(links: string, shell = ""): string {
  const blocks = [
    "<h1>Synthetic protocol evidence</h1>",
    ...Array.from({ length: 5 }, (_, index) => `<p>Stable evidence paragraph ${index + 1}.</p>`),
    "<h2>Synthetic section two</h2>",
    ...Array.from({ length: 5 }, (_, index) => `<p>Stable evidence paragraph ${index + 6}.</p>`),
    "<h2>Synthetic section three</h2>",
    ...Array.from({ length: 5 }, (_, index) => `<p>Stable evidence paragraph ${index + 11}.</p>`),
    "<h2>Synthetic section four</h2>",
    ...Array.from({ length: 4 }, (_, index) => `<p>Stable evidence paragraph ${index + 16}.</p>`),
  ];
  return `<html><head><title>Synthetic protocol evidence</title><meta name="author" content="Test fixture"><meta name="description" content="Privacy-safe regression fixture">${shell}</head><body><article>${blocks.join("")}<div>${links}</div></article></body></html>`;
}

async function anthropicRegressionTests(): Promise<void> {
  const destinations = Array.from({ length: 8 }, (_, index) => ({
    href: `https://fixture.test/resource/${index + 1}?evidence=${index + 1}`,
    text: `Reference ${index + 1}`,
  }));
  const linksA = destinations.map(({ href, text }) => `<a href="${href}">${text}</a>`).join(" ");
  const linksB = [...destinations].reverse().map(({ href, text }, index) => {
    const separator = href.includes("?") ? "&" : "?";
    return `<a href="${href}${separator}utm_campaign=volatile#request-${index}"> ${text} </a>`;
  }).join(" ");
  const first = await htmlIdentity(anthropicShapedFixture(linksA, '<script nonce="one">requestId="one"</script>'));
  const second = await htmlIdentity(anthropicShapedFixture(linksB, '<script nonce="two">requestId="two"</script>'));
  assert.equal(first.normalizedContentHash, second.normalizedContentHash);
  assert.deepEqual(first.diagnostics, second.diagnostics);
  assert.deepEqual(
    { blocks: first.diagnostics.blockCount, links: first.diagnostics.linkCount, headings: first.diagnostics.headingCount },
    { blocks: 23, links: 8, headings: 4 },
  );
  assert.equal(first.diagnostics.extractionContainer, "article");
  assert.equal(first.diagnostics.extractionTruncated, false);
}

async function versionSeparationAndReuseTests(): Promise<void> {
  const database = new SQLiteD1();
  try {
    const canonicalUrl = "https://example.test/v2-version-separation";
    const canonicalUrlHash = await sha256(canonicalUrl);
    const sourceDocumentId = `source-${canonicalUrlHash}`;
    const bodyA = linkFixture('<a href="/evidence?utm_source=one#first">Evidence</a>');
    const bodyB = bodyA.replace("</head>", '<script nonce="different">requestId="different"</script></head>')
      .replace("utm_source=one#first", "utm_medium=two#second");
    const normalized = await htmlIdentity(bodyA, canonicalUrl);
    database.sqlite.prepare(`
      INSERT INTO source_documents
        (id, canonical_url, canonical_url_hash, media_kind, admission_state, copyright_storage_mode, current_version_id)
      VALUES (?, ?, ?, 'html', 'admitted', 'metadata_only', 'historical-v1-version')
    `).run(sourceDocumentId, canonicalUrl, canonicalUrlHash);
    database.sqlite.prepare(`
      INSERT INTO source_document_versions
        (id, source_document_id, content_hash, transport_hash, normalized_content_hash,
         hash_semantics_version, retrieved_url, retrieved_at, extraction_status, extraction_version)
      VALUES ('historical-v1-version', ?, ?, ?, ?, 'normalized_content_v1', ?, '2026-08-01T00:00:00Z', 'metadata_only', 'source-normalized-html-v1')
    `).run(sourceDocumentId, "1".repeat(64), "1".repeat(64), normalized.normalizedContentHash, canonicalUrl);
    const historicalBefore = database.sqlite.prepare("SELECT * FROM source_document_versions WHERE id = 'historical-v1-version'").get();
    const rawStore = { put: async () => undefined, delete: async () => undefined } as unknown as Pick<R2Bucket, "put" | "delete">;
    const capture = (body: string) => captureAdmittedSource({ DB: database.asD1(), RAW_STORE: rawStore }, {
      canonicalUrl,
      retrievedUrl: canonicalUrl,
      contentType: "text/html",
      body,
      extraction: extractHtmlDocument(body),
      mediaKind: "html",
      admissionState: "admitted",
      copyrightStorageMode: "metadata_only",
      httpStatus: 200,
    });
    const first = await capture(bodyA);
    const second = await capture(bodyB);
    const referenceOnly = await capture(bodyB.replace("/evidence", "/different"));
    assert.notEqual(first.sourceDocumentVersionId, "historical-v1-version");
    assert.match(first.sourceDocumentVersionId, /-normalized_content_v3-/);
    assert.equal(second.sourceDocumentVersionId, first.sourceDocumentVersionId);
    assert.equal(second.observationClassification, "transport_only_drift");
    assert.equal(referenceOnly.sourceDocumentVersionId, first.sourceDocumentVersionId);
    assert.equal(referenceOnly.observationClassification, "reference_only_drift");
    assert.notEqual(first.transportHash, second.transportHash);
    assert.equal(first.normalizedContentHash, second.normalizedContentHash);
    assert.deepEqual(database.sqlite.prepare("SELECT * FROM source_document_versions WHERE id = 'historical-v1-version'").get(), historicalBefore);
    assert.equal(database.sqlite.prepare("SELECT COUNT(*) AS count FROM source_document_versions").get()?.count, 2);
    const observations = database.sqlite.prepare(`
      SELECT hash_semantics_version, extraction_version, normalization_policy_version
      FROM source_document_version_observations
      WHERE source_document_version_id = ? ORDER BY id
    `).all(first.sourceDocumentVersionId);
    assert.equal(observations.length, 3);
    assert.ok(observations.every((row) => row.hash_semantics_version === "normalized_content_v3"));
    assert.ok(observations.every((row) => row.extraction_version === "source-normalized-html-v4"));
    assert.ok(observations.every((row) => row.normalization_policy_version === "source-normalized-html-v4"));
  } finally {
    database.close();
  }
}

async function observationChronologyTests(): Promise<void> {
  const database = new SQLiteD1();
  try {
    const rawStore = { put: async () => undefined, delete: async () => undefined } as unknown as Pick<R2Bucket, "put" | "delete">;
    const canonicalUrl = "https://example.test/observation-chronology";
    const capture = (body: string, retrievedAt: string, transportHash: string) => captureAdmittedSource({ DB: database.asD1(), RAW_STORE: rawStore }, {
      canonicalUrl,
      retrievedUrl: canonicalUrl,
      contentType: "text/html",
      body,
      extraction: extractHtmlDocument(body),
      mediaKind: "html",
      admissionState: "admitted",
      copyrightStorageMode: "metadata_only",
      httpStatus: 200,
      retrievedAt,
      transportHash,
    });
    const paperA = "<article><p>Read <a href=\"/paper-a\">the paper</a>.</p></article>";
    const paperB = "<article><p>Read <a href=\"/paper-b\">the paper</a>.</p></article>";
    await capture(paperA, "2026-08-10T00:00:01Z", "1".repeat(64));
    await capture(paperB, "2026-08-10T00:00:03Z", "0".repeat(64));
    database.sqlite.exec("UPDATE source_document_version_observations SET created_at = '2026-08-10 00:00:00'");
    const latestByRetrievedAt = await capture(paperA, "2026-08-10T00:00:02Z", "f".repeat(64));
    assert.equal(latestByRetrievedAt.observationClassification, "reference_only_drift", "classification uses the latest retrieved observation, not hash-derived observation ID order");
    const retrievedOrder = database.sqlite.prepare(`
      SELECT retrieved_at FROM source_document_version_observations
      ORDER BY julianday(retrieved_at) DESC, retrieved_at DESC, id DESC
    `).all().map((row) => row.retrieved_at);
    assert.deepEqual(retrievedOrder, ["2026-08-10T00:00:03Z", "2026-08-10T00:00:02Z", "2026-08-10T00:00:01Z"]);
  } finally {
    database.close();
  }
}

async function planPolicyBindingTests(): Promise<void> {
  const database = new SQLiteD1();
  try {
    const env = { DB: database.asD1(), RAW_STORE: { put: async () => undefined, delete: async () => undefined }, TRACE_ENVIRONMENT: "preview" } as any;
    const inventory = {
      schemaVersion: "kc-11a-v1",
      generatedAt: "2026-08-02T00:00:00Z",
      categories: { source_url: [{ id: "fixture", url: "https://example.test/fixture" }] },
    };
    const inventoryIdentity = await sha256(canonicalJson(inventory));
    const snapshotJson = canonicalJson(inventory);
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_inventory_snapshots
        (id, schema_version, inventory_identity, snapshot_json, policy_version, created_by)
      VALUES ('historical-v1-snapshot', 'kc-11a-v1', ?, ?, 'kc-11c-v1', 'historical-reviewer')
    `).run(inventoryIdentity, snapshotJson);
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_inventory_authority
        (id, snapshot_id, schema_version, policy_version, decision, actor, idempotency_key, correlation_id)
      VALUES ('historical-v1-authority', 'historical-v1-snapshot', 'kc-11a-v1', 'kc-11c-v1', 'authorised', 'historical-reviewer', 'historical-v1-authority-key', 'historical-v1-correlation')
    `).run();
    await assert.rejects(() => loadCurrentBackfillInventory(env, "historical-v1-snapshot"), /not currently authorised/);

    const authority = await establishAuthoritativeInventory(env, inventory, "kc-11c-v3", "reviewer@example.test", "v3-authority-key");
    assert.equal(authority.snapshotId, "historical-v1-snapshot", "immutable inventory bytes may be reused without reusing their authority decision");
    const authorityPolicies = database.sqlite.prepare("SELECT policy_version FROM knowledge_source_backfill_inventory_authority ORDER BY generation").all();
    assert.deepEqual(authorityPolicies.map((row) => row.policy_version), ["kc-11c-v1", "kc-11c-v3"]);

    const plan = await buildBackfillPlan(inventory, { recordIds: ["fixture"], limit: 1 }, authority.snapshotId);
    assert.equal(plan.planVersion, "kc-11c-v3");
    assert.equal(plan.sourceHashSemanticsVersion, "normalized_content_v3");
    assert.deepEqual(plan.normalizationPolicyVersions, SOURCE_NORMALIZATION_POLICY_VERSIONS);
    assert.equal(await verifyPlanHash(plan, plan.planHash), true);

    const { planHash: _ignored, ...unsignedV2 } = plan;
    const legacyUnsigned = {
      ...unsignedV2,
      planVersion: "kc-11c-v1",
      sourceHashSemanticsVersion: "normalized_content_v1",
      normalizationPolicyVersions: Object.fromEntries(Object.keys(SOURCE_NORMALIZATION_POLICY_VERSIONS)
        .map((key) => [key, `source-normalized-${key}-v1`])),
    };
    const legacyHash = await sha256(canonicalJson(legacyUnsigned));
    const legacyPlan = { ...legacyUnsigned, planHash: legacyHash };
    assert.notEqual(legacyHash, plan.planHash);
    assert.equal(await verifyPlanHash(legacyPlan as any, legacyHash), false);
    await assert.rejects(
      () => approveBackfillPlan(env, legacyPlan as any, legacyHash, "publisher@example.test", "legacy-plan-approval"),
      /Plan hash does not match/,
    );
  } finally {
    database.close();
  }
}

function schemaObjects(database: SQLiteD1): string[] {
  const tables = [
    "source_document_versions",
    "source_document_version_observations",
    "knowledge_source_backfill_items",
    "knowledge_source_backfill_inventory_snapshots",
    "knowledge_source_backfill_inventory_authority",
  ];
  const placeholders = tables.map(() => "?").join(",");
  return database.sqlite.prepare(`
    SELECT type || ':' || name AS identity FROM sqlite_master
    WHERE (tbl_name IN (${placeholders}) AND type IN ('index','trigger'))
       OR name = 'knowledge_source_backfill_current_inventory_authority'
    ORDER BY identity
  `).all(...tables).map((row) => String(row.identity));
}

function incomingForeignKeys(database: SQLiteD1): string[] {
  const targets = new Set(["source_document_versions", "source_document_version_observations", "knowledge_source_backfill_items"]);
  const result: string[] = [];
  const tables = database.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  for (const { name } of tables) {
    const identifier = String(name).replaceAll('"', '""');
    for (const foreignKey of database.sqlite.prepare(`PRAGMA foreign_key_list("${identifier}")`).all()) {
      if (targets.has(String(foreignKey.table))) result.push(canonicalJson({ child: name, ...foreignKey }));
    }
  }
  return result.sort();
}

function rows(database: SQLiteD1, table: string, order: string): unknown[] {
  return database.sqlite.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all();
}

function rejectsSql(database: SQLiteD1, sql: string): void {
  assert.throws(() => database.sqlite.prepare(sql).run());
}

function migrationPreservationTests(): void {
  const database = new SQLiteD1(true, true, false);
  try {
    database.sqlite.exec("PRAGMA foreign_keys = ON");
    database.sqlite.exec(`
      INSERT INTO source_documents
        (id, canonical_url, canonical_url_hash, media_kind, admission_state, copyright_storage_mode, current_version_id)
      VALUES ('migration-document', 'https://example.test/migration', 'migration-url-hash', 'html', 'admitted', 'metadata_only', 'migration-v1-version');
      INSERT INTO source_document_versions
        (id, source_document_id, content_hash, retrieved_url, retrieved_at, extraction_status)
      VALUES ('migration-legacy-version', 'migration-document', '${"0".repeat(64)}', 'https://example.test/migration', '2026-08-01T00:00:00Z', 'metadata_only');
      INSERT INTO source_document_versions
        (id, source_document_id, content_hash, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_status, extraction_version)
      VALUES ('migration-v1-version', 'migration-document', '${"1".repeat(64)}', '${"1".repeat(64)}', '${"2".repeat(64)}',
              'normalized_content_v1', 'https://example.test/migration', '2026-08-01T01:00:00Z', 'metadata_only', 'source-normalized-html-v1');
      INSERT INTO source_document_version_observations
        (id, source_document_version_id, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_version, normalized_metadata_hash, normalized_blocks_hash,
         normalized_links_hash, normalized_structure_hash, block_count, link_count, heading_count,
         extraction_container, extraction_truncated, normalization_policy_version)
      VALUES ('migration-v1-observation', 'migration-v1-version', '${"1".repeat(64)}', '${"2".repeat(64)}',
              'normalized_content_v1', 'https://example.test/migration', '2026-08-01T01:00:00Z', 'source-normalized-html-v1',
              '${"3".repeat(64)}', '${"4".repeat(64)}', '${"5".repeat(64)}', '${"6".repeat(64)}', 23, 8, 4, 'article', 0, 'source-normalized-html-v1');
      INSERT INTO knowledge_source_backfill_batches
        (id, environment, inventory_schema_version, inventory_identity, plan_hash, plan_json,
         selection_json, ceilings_json, state, correlation_id)
      VALUES ('migration-batch', 'preview', 'kc-11a-v1', 'migration-inventory', 'migration-plan-hash',
              '{"inventorySnapshotId":"migration-v1-snapshot"}', '{}', '{}', 'completed', 'migration-correlation');
      INSERT INTO knowledge_source_backfill_items
        (id, batch_id, inventory_record_id, category, canonical_url, source_document_id,
         source_document_version_id, outcome, reason_code, content_hash, transport_hash,
         normalized_content_hash, hash_semantics_version, correlation_id, idempotency_key, actor)
      VALUES ('migration-v1-item', 'migration-batch', 'migration-record', 'source_url', 'https://example.test/migration',
              'migration-document', 'migration-v1-version', 'metadata_only', 'captured_admitted_source',
              '${"1".repeat(64)}', '${"1".repeat(64)}', '${"2".repeat(64)}', 'normalized_content_v1',
              'migration-correlation', 'migration-item-key', 'migration-actor');
      INSERT INTO knowledge_source_backfill_item_events
        (id, batch_id, item_id, outcome, reason_code, metadata_json, actor, correlation_id)
      VALUES ('migration-v1-event', 'migration-batch', 'migration-v1-item', 'metadata_only', 'captured_admitted_source', '{}', 'migration-actor', 'migration-correlation');
      INSERT INTO knowledge_source_backfill_inventory_snapshots
        (id, schema_version, inventory_identity, snapshot_json, policy_version, created_by)
      VALUES ('migration-v1-snapshot', 'kc-11a-v1', 'migration-inventory', '{}', 'kc-11c-v1', 'migration-actor');
      INSERT INTO knowledge_source_backfill_inventory_authority
        (id, snapshot_id, schema_version, policy_version, decision, actor, idempotency_key, correlation_id)
      VALUES ('migration-v1-authority', 'migration-v1-snapshot', 'kc-11a-v1', 'kc-11c-v1', 'authorised', 'migration-actor', 'migration-authority-key', 'migration-correlation');
    `);
    const preservedTables = [
      ["source_document_versions", "id"],
      ["source_document_version_observations", "id"],
      ["knowledge_source_backfill_items", "id"],
      ["knowledge_source_backfill_inventory_snapshots", "id"],
      ["knowledge_source_backfill_inventory_authority", "generation"],
    ] as const;
    const beforeRows = Object.fromEntries(preservedTables.map(([table, order]) => [table, rows(database, table, order)]));
    const beforeObjects = schemaObjects(database);
    const beforeForeignKeys = incomingForeignKeys(database);

    database.sqlite.exec(readFileSync("db/migration-0061-normalized-content-v2.sql", "utf8"));

    for (const [table, order] of preservedTables) assert.deepEqual(rows(database, table, order), beforeRows[table], `${table} historical rows are preserved exactly`);
    assert.deepEqual(schemaObjects(database), beforeObjects, "all associated indexes, triggers, and the authority view are preserved");
    assert.deepEqual(incomingForeignKeys(database), beforeForeignKeys, "all incoming foreign-key definitions are preserved");
    assert.equal(database.sqlite.prepare("SELECT authority_decision_id FROM knowledge_source_backfill_current_inventory_authority").get()?.authority_decision_id, "migration-v1-authority");

    const beforeV3Rows = Object.fromEntries(preservedTables.map(([table, order]) => [table, rows(database, table, order)]));
    const beforeV3Objects = schemaObjects(database);
    const beforeV3ForeignKeys = incomingForeignKeys(database);
    database.sqlite.exec(readFileSync("db/migration-0062-normalized-content-v3-reference-drift.sql", "utf8"));
    for (const [table, order] of preservedTables) assert.deepEqual(rows(database, table, order), beforeV3Rows[table], `${table} v1/v2 rows are preserved exactly by v3 migration`);
    assert.deepEqual(schemaObjects(database), beforeV3Objects, "v3 migration preserves associated indexes, triggers, and authority view");
    assert.deepEqual(incomingForeignKeys(database), beforeV3ForeignKeys, "v3 migration preserves incoming foreign-key definitions");

    database.sqlite.prepare(`
      INSERT INTO source_document_versions
        (id, source_document_id, content_hash, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_status, extraction_version)
      VALUES ('migration-v2-version', 'migration-document', ?, ?, ?, 'normalized_content_v2',
              'https://example.test/migration', '2026-08-02T00:00:00Z', 'metadata_only', 'source-normalized-html-v2')
    `).run("7".repeat(64), "7".repeat(64), "8".repeat(64));
    database.sqlite.prepare(`
      INSERT INTO source_document_versions
        (id, source_document_id, content_hash, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_status, extraction_version)
      VALUES ('migration-v3-version', 'migration-document', ?, ?, ?, 'normalized_content_v3',
              'https://example.test/migration', '2026-08-03T00:00:00Z', 'metadata_only', 'source-normalized-html-v3')
    `).run("9".repeat(64), "9".repeat(64), "a".repeat(64));
    database.sqlite.prepare(`
      INSERT INTO source_document_version_observations
        (id, source_document_version_id, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_version, normalization_policy_version)
      VALUES ('migration-v2-observation', 'migration-v2-version', ?, ?, 'normalized_content_v2',
              'https://example.test/migration', '2026-08-02T00:00:00Z', 'source-normalized-html-v2', 'source-normalized-html-v2')
    `).run("7".repeat(64), "8".repeat(64));
    database.sqlite.prepare(`
      INSERT INTO source_document_version_observations
        (id, source_document_version_id, transport_hash, normalized_content_hash, hash_semantics_version,
         retrieved_url, retrieved_at, extraction_version, normalization_policy_version)
      VALUES ('migration-v3-observation', 'migration-v3-version', ?, ?, 'normalized_content_v3',
              'https://example.test/migration', '2026-08-03T00:00:00Z', 'source-normalized-html-v3', 'source-normalized-html-v3')
    `).run("9".repeat(64), "a".repeat(64));
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_items
        (id, batch_id, inventory_record_id, category, outcome, hash_semantics_version,
         correlation_id, idempotency_key, actor)
      VALUES ('migration-v2-item', 'migration-batch', 'migration-v2-record', 'source_url', 'planned',
              'normalized_content_v2', 'migration-correlation', 'migration-v2-item-key', 'migration-actor')
    `).run();
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_items
        (id, batch_id, inventory_record_id, category, outcome, hash_semantics_version,
         correlation_id, idempotency_key, actor)
      VALUES ('migration-v3-item', 'migration-batch', 'migration-v3-record', 'source_url', 'planned',
              'normalized_content_v3', 'migration-correlation', 'migration-v3-item-key', 'migration-actor')
    `).run();
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_items
        (id, batch_id, inventory_record_id, category, outcome, correlation_id, idempotency_key, actor)
      VALUES ('migration-legacy-item', 'migration-batch', 'migration-legacy-record', 'source_url', 'planned',
              'migration-correlation', 'migration-legacy-item-key', 'migration-actor')
    `).run();
    assert.deepEqual(database.sqlite.prepare("SELECT DISTINCT hash_semantics_version FROM source_document_versions ORDER BY hash_semantics_version").all().map((row) => row.hash_semantics_version), ["legacy_raw_v1", "normalized_content_v1", "normalized_content_v2", "normalized_content_v3"]);
    assert.deepEqual(database.sqlite.prepare("SELECT DISTINCT hash_semantics_version FROM source_document_version_observations ORDER BY hash_semantics_version").all().map((row) => row.hash_semantics_version), ["normalized_content_v1", "normalized_content_v2", "normalized_content_v3"]);
    assert.deepEqual(database.sqlite.prepare("SELECT DISTINCT hash_semantics_version FROM knowledge_source_backfill_items ORDER BY hash_semantics_version").all().map((row) => row.hash_semantics_version), ["legacy_raw_v1", "normalized_content_v1", "normalized_content_v2", "normalized_content_v3"]);

    rejectsSql(database, `INSERT INTO source_document_versions (id, source_document_id, content_hash, hash_semantics_version, retrieved_url, retrieved_at) VALUES ('bad-version', 'migration-document', 'bad-version-hash', 'unknown', 'https://example.test', '2026-08-02')`);
    rejectsSql(database, `INSERT INTO source_document_version_observations (id, source_document_version_id, transport_hash, normalized_content_hash, hash_semantics_version, retrieved_url, retrieved_at, extraction_version) VALUES ('bad-observation', 'migration-v2-version', 'bad-observation-transport', 'bad-observation-normalized', 'unknown', 'https://example.test', '2026-08-02', 'bad')`);
    rejectsSql(database, `INSERT INTO source_document_version_observations (id, source_document_version_id, transport_hash, normalized_content_hash, hash_semantics_version, retrieved_url, retrieved_at, extraction_version) VALUES ('legacy-observation', 'migration-v2-version', 'legacy-observation-transport', 'legacy-observation-normalized', 'legacy_raw_v1', 'https://example.test', '2026-08-02', 'bad')`);
    rejectsSql(database, `INSERT INTO knowledge_source_backfill_items (id, batch_id, inventory_record_id, category, outcome, hash_semantics_version, correlation_id, idempotency_key, actor) VALUES ('bad-item', 'migration-batch', 'bad-item-record', 'source_url', 'planned', 'unknown', 'migration-correlation', 'bad-item-key', 'migration-actor')`);

    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_inventory_snapshots
        (id, schema_version, inventory_identity, snapshot_json, policy_version, created_by)
      VALUES ('migration-v2-snapshot', 'kc-11a-v1', 'migration-inventory-v2', '{}', 'kc-11c-v2', 'migration-actor')
    `).run();
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_inventory_authority
        (id, snapshot_id, schema_version, policy_version, decision, actor, idempotency_key, correlation_id)
      VALUES ('migration-v2-authority', 'migration-v2-snapshot', 'kc-11a-v1', 'kc-11c-v2', 'authorised', 'migration-actor', 'migration-v2-authority-key', 'migration-correlation')
    `).run();
    database.sqlite.prepare(`
      INSERT INTO knowledge_source_backfill_inventory_snapshots
        (id, schema_version, inventory_identity, snapshot_json, policy_version, created_by)
      VALUES ('migration-v3-snapshot', 'kc-11a-v1', 'migration-inventory-v3', '{}', 'kc-11c-v3', 'migration-actor')
    `).run();
    rejectsSql(database, `INSERT INTO knowledge_source_backfill_inventory_snapshots (id, schema_version, inventory_identity, snapshot_json, policy_version, created_by) VALUES ('bad-snapshot', 'kc-11a-v1', 'bad-inventory', '{}', 'kc-11c-v999', 'migration-actor')`);

    assert.throws(() => database.sqlite.prepare("DELETE FROM knowledge_source_backfill_items WHERE id = 'migration-v1-item'").run(), /backfill items are immutable/);
    assert.throws(() => database.sqlite.prepare("UPDATE knowledge_source_backfill_inventory_snapshots SET active = 0 WHERE id = 'migration-v1-snapshot'").run(), /inventory snapshots are immutable/);
    assert.throws(() => database.sqlite.prepare("DELETE FROM knowledge_source_backfill_inventory_authority WHERE id = 'migration-v1-authority'").run(), /append-only/);
    assert.equal(database.sqlite.prepare("PRAGMA quick_check").get()?.quick_check, "ok");
    assert.deepEqual(database.sqlite.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
  }
}

/** EXTRACTOR-01: the container holding the page's <h1> is used, so related-post
 *  <article> cards never replace a <main> article body. Fictional fixtures. */
function primaryHeadingContainerTests(): void {
  const body = (n: number) => `<p>Fictional body paragraph ${n} explains how the example team tested an on-device classifier in simulated conversations.</p>`;
  const card = (title: string) => `<article class="card"><h3>${title}</h3><p>May 2026</p><a href="/blog/${title.toLowerCase().replace(/ /g, "-")}">Learn more</a></article>`;
  const texts = (html: string) => extractHtmlDocument(html).blocks.map((block) => block.text);

  // The diagnosed shape: body in <main> without an <article> wrapper, related cards as <article>.
  const related = `<html><head><title>Fictional</title></head><body><header><nav><a href="/">Home</a></nav></header><main>
    <h1>Fictional headline about on-device safety</h1>${body(1)}${body(2)}${body(3)}
    <section><h2>Related posts</h2>${card("Fictional card one")}${card("Fictional card two")}</section></main></body></html>`;
  const extracted = extractHtmlDocument(related);
  assert.equal(extracted.diagnostics.container, "main");
  assert.equal(extracted.diagnostics.extractionMethod, "deterministic_html_v2");
  assert.equal(extracted.blocks[0].text, "Fictional headline about on-device safety");
  assert.ok(texts(related).some((text) => text.startsWith("Fictional body paragraph 3")), "the body is extracted");
  for (const block of extracted.blocks) {
    assert.equal(related.slice(block.sourceStart, block.sourceEnd).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().length > 0, true, "locators still point into the original HTML");
  }

  // A card <article> before the real one: the <article> holding the <h1> is used.
  const cardFirst = `<html><body><main>${card("Fictional teaser")}<article><h1>Fictional real story</h1>${body(1)}</article></main></body></html>`;
  assert.equal(extractHtmlDocument(cardFirst).diagnostics.container, "article");
  assert.deepEqual(texts(cardFirst).slice(0, 2), ["Fictional real story", texts(cardFirst)[1]]);
  assert.ok(texts(cardFirst)[1].startsWith("Fictional body paragraph 1"));
  assert.ok(!texts(cardFirst).includes("Fictional teaser"));

  // Unchanged behaviour: an <article> wrapping the headline, no <h1>, or a logo <h1> outside article/main.
  const wrapped = `<html><body><main><article><h1>Fictional wrapped</h1>${body(1)}</article>${card("Fictional aside")}</main></body></html>`;
  assert.equal(extractHtmlDocument(wrapped).diagnostics.container, "article");
  assert.ok(!texts(wrapped).includes("Fictional aside"));
  const noHeading = `<html><body><main>${body(9)}${card("Fictional only card")}</main></body></html>`;
  assert.equal(extractHtmlDocument(noHeading).diagnostics.container, "article", "without an <h1> the first article is still used");
  const logo = `<html><body><header><h1>Fictional Site</h1></header><article><h2>Fictional post</h2>${body(2)}</article></body></html>`;
  assert.equal(extractHtmlDocument(logo).diagnostics.container, "article", "a header logo <h1> does not change the choice");
}

/** EXTRACTOR-01-R1: every locator addresses its own content in the input
 *  HTML, also after removed elements; checked by re-extracting that slice. */
function locatorAddresses(html: string, block: { sourceStart: number; sourceEnd: number; text: string }): boolean {
  return extractHtmlDocument(html.slice(block.sourceStart, block.sourceEnd)).text === block.text;
}

async function originalLocatorTests(): Promise<void> {
  // Codex's minimal reproduction: a removed <nav> before the paragraph.
  const minimal = "<main><h1>Real report</h1><nav>MENU</nav><p>ARTICLE BODY</p><article><h2>Related card</h2></article></main>";
  const body = extractHtmlDocument(minimal).blocks.find((block) => block.text === "ARTICLE BODY")!;
  assert.equal(minimal.slice(body.sourceStart, body.sourceEnd), "<p>ARTICLE BODY</p>");
  assert.equal(body.locator, `html:${minimal.indexOf("<p>ARTICLE BODY")}-${minimal.indexOf("<p>ARTICLE BODY") + "<p>ARTICLE BODY</p>".length}`);

  // Removed elements of different lengths before, between and inside paragraphs, with
  // entities, line breaks and non-ASCII text; links are mapped the same way.
  const page = [
    "<!doctype html><html><head><style>p{color:red}</style><script>var a = '<p>not content</p>';</script></head><body>",
    "<header><h1>Fictional Site</h1><nav><a href='/'>Home</a></nav></header>",
    "<main><!-- a comment that is removed --><h1>Fictional on-device report</h1>",
    "<svg width='1'><path d='M0 0'/></svg><p>First paragraph: café &amp; naïve résumé — tested in Zürich.</p>",
    "<aside>Advert text that is removed</aside><script>window.x = 1;</script>",
    "<p>Second paragraph<br>continues on a new line with <a href='/evidence'>a linked source</a>.</p>",
    "<form><input name='q'></form><ul><li>List item one</li><li>List item <noscript>hidden</noscript>two</li></ul>",
    "<p>Inline <svg><text>icon</text></svg>removal inside a paragraph.</p>",
    "<footer>Footer text</footer></main></body></html>",
  ].join("\n");
  const extracted = extractHtmlDocument(page);
  assert.equal(extracted.diagnostics.container, "main");
  assert.deepEqual(extracted.blocks.map((block) => block.text), [
    "Fictional on-device report",
    "First paragraph: café & naïve résumé — tested in Zürich.",
    "Second paragraph continues on a new line with a linked source .",
    "List item one",
    "List item two",
    "Inline removal inside a paragraph.",
  ]);
  for (const block of extracted.blocks) assert.ok(locatorAddresses(page, block), `${block.locator} addresses "${block.text}"`);
  const link = extracted.links.find((candidate) => candidate.href === "/evidence")!;
  assert.equal(page.slice(link.sourceStart, link.sourceEnd), "<a href='/evidence'>a linked source</a>");

  // Locators propagate unchanged to chunks and assertions.
  const database = new SQLiteD1();
  try {
    const rawStore = { put: async () => undefined, delete: async () => undefined } as unknown as Pick<R2Bucket, "put" | "delete">;
    const captured = await captureAdmittedSource({ DB: database.asD1(), RAW_STORE: rawStore }, {
      canonicalUrl: "https://example.test/locators", retrievedUrl: "https://example.test/locators",
      contentType: "text/html", body: page, extraction: extracted, mediaKind: "html",
      admissionState: "admitted", copyrightStorageMode: "private_full_text", httpStatus: 200,
    });
    await extractStructuredSource(database.asD1(), {
      sourceDocumentVersionId: captured.sourceDocumentVersionId, sourceContentHash: captured.contentHash, extraction: extracted,
    });
    const chunks = database.sqlite.prepare("SELECT start_locator, text_excerpt FROM source_chunks WHERE source_document_version_id = ? ORDER BY chunk_index")
      .all(captured.sourceDocumentVersionId) as Array<{ start_locator: string; text_excerpt: string }>;
    assert.equal(chunks.length, extracted.blocks.length);
    for (const chunk of chunks) {
      const [start, end] = chunk.start_locator.replace("html:", "").split("-").map(Number);
      assert.ok(locatorAddresses(page, { sourceStart: start, sourceEnd: end, text: chunk.text_excerpt }), `chunk ${chunk.start_locator}`);
    }
    const assertions = database.sqlite.prepare("SELECT a.start_locator, a.end_locator, c.start_locator AS chunk_locator, a.admission_state, a.reviewer_state FROM claim_assertions a JOIN source_chunks c ON c.id = a.source_chunk_id WHERE a.source_document_version_id = ?")
      .all(captured.sourceDocumentVersionId) as Array<Record<string, string>>;
    assert.ok(assertions.length > 0, "the fixture yields at least one proposed assertion");
    for (const assertion of assertions) {
      assert.equal(assertion.start_locator, assertion.chunk_locator);
      assert.deepEqual([assertion.admission_state, assertion.reviewer_state], ["pending", "proposed"]);
    }
  } finally {
    database.close();
  }
}

/** EXTRACTOR-01-R1: only an eligible <h1> (outside removed elements) selects the container. */
function eligibleHeadingContainerTests(): void {
  const body = "<p>REAL BODY: the fictional research team reported simulated results while preserving privacy.</p>";
  const pick = (html: string) => extractHtmlDocument(html);
  const realBody = (html: string) => pick(html).text.includes("REAL BODY");

  // Codex's cases: an <h1> inside navigation or a script string never selects an unrelated card.
  const navigation = `<main><article><h2>Real report</h2>${body}</article><article><nav><h1>Navigation menu</h1></nav><h2>Unrelated card</h2></article></main>`;
  const scripted = `<main><article><h2>Real report</h2>${body}</article><article><script>const template = '<h1>Not a real heading</h1>';</script><h2>Unrelated card</h2></article></main>`;
  for (const html of [navigation, scripted]) {
    assert.equal(pick(html).diagnostics.container, "article");
    assert.ok(realBody(html) && !pick(html).text.includes("Unrelated card"), "the baseline first article is kept");
  }
  // A header logo <h1> is ignored; the genuine article heading in <main> still selects it.
  const logo = `<html><body><header><h1>Fictional Site</h1></header><main><h1>Genuine story</h1>${body}<article><h3>Related card</h3></article></main></body></html>`;
  assert.equal(pick(logo).diagnostics.container, "main");
  assert.ok(realBody(logo));
  // A header logo as the only <h1>: unchanged first-article fallback.
  const logoOnly = `<html><body><header><h1>Fictional Site</h1></header><article><h2>Fictional post</h2>${body}</article></body></html>`;
  assert.equal(pick(logoOnly).diagnostics.container, "article");
  // A card before the genuine article that holds the <h1>.
  const cardFirst = `<main><article class="card"><h3>Teaser</h3></article><article><h1>Genuine story</h1>${body}</article></main>`;
  assert.ok(realBody(cardFirst) && !pick(cardFirst).text.includes("Teaser"));
  // Several legitimate <h1>s: the container holding the first one is used (documented limitation).
  const twoHeadings = `<main><article><h1>First story</h1>${body}</article><article><h1>Second story</h1><p>Second body text for the fixture.</p></article></main>`;
  assert.ok(pick(twoHeadings).text.startsWith("First story"));
  // An article without an <h1>, and the existing nested and fallback behaviour.
  const noHeading = `<main><article><h2>Real report</h2>${body}</article></main>`;
  assert.equal(pick(noHeading).diagnostics.container, "article");
  const nested = `<article><h1>Outer story</h1>${body}<article><h3>Embedded card</h3></article></article>`;
  assert.ok(realBody(nested));
  assert.equal(pick(`<div><h1>Only a div</h1>${body}</div>`).diagnostics.container, "document");
}

/** EXTRACTOR-01-R2: a capture can never destroy the stored evidence of an
 *  earlier committed version. Historical versions are written with the
 *  release-E (v1 extraction / v3 normalization) code they were written with. */
async function captureUpgradePreservationTests(): Promise<void> {
  const url = "https://example.test/upgrade";
  const card = (title: string) => `<article class="card"><h3>${title}</h3><p>May 2026</p><a href="/related/${title.length}">Learn more</a></article>`;
  const page = `<!doctype html><html><head><title>Fictional upgrade</title></head><body><header><nav><a href="/">Home</a></nav></header><main>
    <h1>Fictional on-device report</h1><svg><path d="M0 0"/></svg>
    <p>First fictional paragraph about a simulated on-device classifier and its measured results.</p>
    <p>Second fictional paragraph describing how the team evaluated privacy in synthetic conversations.</p>
    <section><h2>Related posts</h2>${card("Fictional card one")}${card("Fictional card two")}</section></main></body></html>`;
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");

  type StoredObject = { body: string; metadata: unknown };
  const bucket = (failures: { putAt?: number; deleteFails?: boolean } = {}) => {
    const objects = new Map<string, StoredObject>();
    const operations: Array<{ op: "put" | "delete"; key: string; replaced?: boolean }> = [];
    let puts = 0;
    const store = {
      put: async (key: string, value: string, options?: unknown) => {
        if (failures.putAt !== undefined && ++puts === failures.putAt) throw new Error("injected R2 put failure");
        operations.push({ op: "put", key, replaced: objects.has(key) });
        objects.set(key, { body: String(value), metadata: options });
      },
      delete: async (keys: string | string[]) => {
        if (failures.deleteFails) throw new Error("injected R2 delete failure");
        for (const key of [keys].flat()) { operations.push({ op: "delete", key }); objects.delete(key); }
      },
    };
    return { store: store as unknown as Pick<R2Bucket, "put" | "delete">, objects, operations };
  };
  const captureInput = (body: string, extraction: unknown) => ({
    canonicalUrl: url, retrievedUrl: url, contentType: "text/html", body, extraction: extraction as never,
    mediaKind: "html" as const, admissionState: "admitted" as const, copyrightStorageMode: "private_full_text" as const, httpStatus: 200,
  });
  const versions = (database: SQLiteD1) => database.sqlite.prepare("SELECT * FROM source_document_versions ORDER BY created_at, id").all() as Array<Record<string, unknown>>;
  const snapshot = (objects: Map<string, StoredObject>) => Object.fromEntries([...objects].map(([key, value]) => [key, hash(value.body)]));
  const setup = async (failures?: { putAt?: number; deleteFails?: boolean }) => {
    const database = new SQLiteD1();
    const r2 = bucket(failures);
    const legacyExtraction = releaseEExtractHtml(page);
    const legacy = await releaseECapture({ DB: database.asD1(), RAW_STORE: r2.store }, captureInput(page, legacyExtraction));
    return { database, r2, legacy, legacyRow: versions(database)[0], legacyObjects: snapshot(r2.objects), legacyExtraction };
  };
  const preserved = (state: Awaited<ReturnType<typeof setup>>, label: string) => {
    const row = versions(state.database).find((candidate) => candidate.id === state.legacy.sourceDocumentVersionId);
    assert.deepEqual(row, state.legacyRow, `${label}: the release-E version row is unchanged`);
    for (const [key, digest] of Object.entries(state.legacyObjects)) {
      assert.equal(state.r2.objects.has(key) ? hash(state.r2.objects.get(key)!.body) : null, digest, `${label}: ${key} keeps its bytes`);
    }
    assert.equal(hash(state.r2.objects.get(state.legacy.r2OriginalKey!)!.body), hash(page));
    assert.equal(hash(state.r2.objects.get(state.legacy.r2ExtractedKey!)!.body), hash(JSON.stringify(state.legacyExtraction)));
  };

  // A. Same transport bytes under v2/v4: a second immutable version beside the first.
  {
    const state = await setup();
    try {
      assert.equal(state.legacyRow.extraction_version, "source-normalized-html-v3");
      assert.equal(state.legacyExtraction.diagnostics.extractionMethod, "deterministic_html_v1");
      const extraction = extractHtmlDocument(page);
      const upgraded = await captureAdmittedSource({ DB: state.database.asD1(), RAW_STORE: state.r2.store }, captureInput(page, extraction));
      assert.notEqual(upgraded.sourceDocumentVersionId, state.legacy.sourceDocumentVersionId);
      assert.equal(upgraded.transportHash, state.legacy.transportHash, "identical transport bytes");
      assert.equal(upgraded.sourceDocumentVersionId, `source-version-${upgraded.canonicalUrlHash}-normalized_content_v3-${upgraded.normalizedContentHash}`);
      const rows = versions(state.database);
      assert.equal(rows.length, 2);
      const current = rows.find((row) => row.id === upgraded.sourceDocumentVersionId)!;
      assert.equal(current.extraction_version, "source-normalized-html-v4");
      assert.equal(current.extraction_method, "deterministic_html_v2");
      assert.equal(current.content_hash, hash(`normalized_content_v3:${upgraded.normalizedContentHash}`));
      assert.ok(state.r2.operations.every((operation) => operation.op === "put" && !operation.replaced), "no object was overwritten or deleted");
      preserved(state, "A");
      assert.equal(hash(state.r2.objects.get(upgraded.r2OriginalKey!)!.body), hash(page));
      assert.equal(hash(state.r2.objects.get(upgraded.r2ExtractedKey!)!.body), hash(JSON.stringify(extraction)));
      assert.deepEqual([current.r2_original_key, current.r2_extracted_key], [upgraded.r2OriginalKey, upgraded.r2ExtractedKey]);
      const observations = state.database.sqlite.prepare("SELECT source_document_version_id, normalization_policy_version FROM source_document_version_observations ORDER BY normalization_policy_version").all() as Array<Record<string, string>>;
      assert.deepEqual(observations.map((row) => [row.source_document_version_id, row.normalization_policy_version]), [
        [state.legacy.sourceDocumentVersionId, "source-normalized-html-v3"], [upgraded.sourceDocumentVersionId, "source-normalized-html-v4"],
      ]);

      // E. Downstream evidence stays version-specific, with locators into the original HTML.
      for (const [versionId, contentHash, versionExtraction] of [
        [state.legacy.sourceDocumentVersionId, state.legacy.contentHash, state.legacyExtraction],
        [upgraded.sourceDocumentVersionId, upgraded.contentHash, extraction],
      ] as const) {
        await extractStructuredSource(state.database.asD1(), { sourceDocumentVersionId: versionId, sourceContentHash: contentHash, extraction: versionExtraction as never });
      }
      const chunks = state.database.sqlite.prepare("SELECT source_document_version_id, start_locator, text_excerpt FROM source_chunks WHERE source_document_version_id = ?").all(upgraded.sourceDocumentVersionId) as Array<Record<string, string>>;
      // source_chunks is unique per (version, text hash): repeated block texts share one chunk.
      assert.equal(chunks.length, new Set(extraction.blocks.map((block) => block.text)).size);
      for (const chunk of chunks) {
        const [start, end] = chunk.start_locator.replace("html:", "").split("-").map(Number);
        assert.ok(locatorAddresses(page, { sourceStart: start, sourceEnd: end, text: chunk.text_excerpt }));
      }
      const assertions = state.database.sqlite.prepare("SELECT a.source_document_version_id AS version, c.source_document_version_id AS chunk_version, a.admission_state, a.reviewer_state FROM claim_assertions a JOIN source_chunks c ON c.id = a.source_chunk_id").all() as Array<Record<string, string>>;
      assert.ok(assertions.some((row) => row.version === upgraded.sourceDocumentVersionId));
      assert.ok(assertions.every((row) => row.version === row.chunk_version && row.admission_state === "pending" && row.reviewer_state === "proposed"));

      // B. Same-policy replay: no new rows, no storage operations, every object intact.
      const tables = () => state.database.sqlite.prepare("SELECT (SELECT COUNT(*) FROM source_document_versions) v, (SELECT COUNT(*) FROM source_document_version_observations) o, (SELECT COUNT(*) FROM knowledge_index_operations) k, (SELECT COUNT(*) FROM source_chunks) c, (SELECT COUNT(*) FROM claim_assertions) a").get();
      const before = tables(), objectsBefore = snapshot(state.r2.objects), operationsBefore = state.r2.operations.length;
      const replay = await captureAdmittedSource({ DB: state.database.asD1(), RAW_STORE: state.r2.store }, captureInput(page, extractHtmlDocument(page)));
      assert.equal(replay.sourceDocumentVersionId, upgraded.sourceDocumentVersionId);
      assert.deepEqual([replay.r2OriginalKey, replay.r2ExtractedKey], [upgraded.r2OriginalKey, upgraded.r2ExtractedKey]);
      assert.equal(replay.observationClassification, "unchanged");
      assert.deepEqual(tables(), before);
      assert.deepEqual(snapshot(state.r2.objects), objectsBefore);
      assert.equal(state.r2.operations.length, operationsBefore);
    } finally {
      state.database.close();
    }
  }

  // C. Failed upgrades leave the earlier version and its objects intact.
  const upgradeFails = async (
    label: string,
    failures: { putAt?: number; deleteFails?: boolean },
    rigDatabase: (database: SQLiteD1) => void,
    expectedCode: string,
    verify: (state: Awaited<ReturnType<typeof setup>>) => void,
  ) => {
    const state = await setup(failures.putAt !== undefined ? { putAt: failures.putAt + 2 } : { deleteFails: failures.deleteFails });
    try {
      rigDatabase(state.database);
      await assert.rejects(
        () => captureAdmittedSource({ DB: state.database.asD1(), RAW_STORE: state.r2.store }, captureInput(page, extractHtmlDocument(page))),
        (error: { code?: string }) => error.code === expectedCode, label,
      );
      preserved(state, label);
      verify(state);
    } finally {
      state.database.close();
    }
  };
  const failNextBatch = (database: SQLiteD1, afterCommit = false) => {
    const batch = database.batch.bind(database);
    let failed = false;
    database.batch = (async (statements: never) => {
      if (failed) return batch(statements);
      failed = true;
      if (afterCommit) { await batch(statements); throw new Error("injected error after commit"); }
      throw new Error("injected D1 batch failure");
    }) as typeof database.batch;
  };
  const failStatement = (database: SQLiteD1, fragment: string, method: "prepare" | "first") => {
    const prepare = database.prepare.bind(database);
    database.prepare = ((sql: string) => {
      if (sql.includes(fragment) && method === "prepare") throw new Error("injected statement failure before dispatch");
      const statement = prepare(sql);
      if (sql.includes(fragment)) statement.first = async () => { throw new Error("injected read failure"); };
      return statement;
    }) as typeof database.prepare;
  };
  const deletes = (state: Awaited<ReturnType<typeof setup>>) => state.r2.operations.filter((operation) => operation.op === "delete").length;
  {
    // A dispatched batch reports failure: it may still commit, so nothing is deleted.
    await upgradeFails("C1 batch failure", {}, (database) => failNextBatch(database), "storage_reconciliation_required", (state) => {
      assert.equal(versions(state.database).length, 1);
      assert.equal(state.r2.objects.size, 4, "the attempt's objects are preserved for reconciliation");
      assert.equal(deletes(state), 0);
    });
  }
  {
    // Second R2 put fails: the attempt's partial upload is removed; nothing else.
    await upgradeFails("C2 storage failure", { putAt: 2 }, () => undefined, "r2_write_failed", (state) => {
      assert.equal(versions(state.database).length, 1);
      assert.equal(state.r2.objects.size, 2);
    });
  }
  {
    // The batch committed but reported an error: the version references the objects, so they are kept.
    await upgradeFails("C3 error after commit", {}, (database) => failNextBatch(database, true), "storage_reconciliation_required", (state) => {
      const rows = versions(state.database);
      assert.equal(rows.length, 2);
      const committed = rows.find((row) => row.id !== state.legacy.sourceDocumentVersionId)!;
      assert.ok(state.r2.objects.has(String(committed.r2_original_key)) && state.r2.objects.has(String(committed.r2_extracted_key)));
    });
  }
  {
    // The batch completed but the committed row cannot be read back: everything is preserved.
    await upgradeFails("C4 unconfirmed commit", {}, (database) => failStatement(database, "SELECT r2_original_key, r2_extracted_key FROM source_document_versions WHERE id = ?", "first"), "storage_reconciliation_required", (state) => {
      assert.equal(versions(state.database).length, 2);
      assert.equal(state.r2.objects.size, 4, "the attempt's objects are kept, not deleted");
      assert.equal(deletes(state), 0);
    });
  }
  {
    // A dispatched batch fails while R2 deletion would also fail: no deletion is even attempted.
    await upgradeFails("C5 delete failure", { deleteFails: true }, (database) => failNextBatch(database), "storage_reconciliation_required", (state) => {
      assert.equal(versions(state.database).length, 1);
      assert.equal(state.r2.objects.size, 4);
    });
  }
  {
    // Metadata fails before any batch is dispatched: the attempt's unreferenced objects are removed.
    await upgradeFails("C6 failure before dispatch", {}, (database) => failStatement(database, "INSERT OR IGNORE INTO source_document_versions", "prepare"), "database_write_failed", (state) => {
      assert.equal(versions(state.database).length, 1);
      assert.equal(state.r2.objects.size, 2, "only the attempt's own objects were removed");
    });
  }

  // R3. Delayed commit: the batch is dispatched, reports an ambiguous failure
  // while its commit is outstanding, a reader then finds no reference, and the
  // commit lands afterwards. Nothing the commit references may be deleted.
  const delayCommit = (database: SQLiteD1) => {
    const batch = database.batch.bind(database);
    let outstanding: (() => Promise<unknown>) | undefined;
    database.batch = (async (statements: never) => {
      if (outstanding) return batch(statements);
      outstanding = () => batch(statements);
      throw new Error("injected ambiguous D1 failure: commit outstanding");
    }) as typeof database.batch;
    return async () => { assert.ok(outstanding, "the metadata batch was dispatched"); await outstanding(); };
  };
  const referencing = (database: SQLiteD1, keys: Array<string | null>) => (database.sqlite.prepare(
    "SELECT COUNT(*) AS n FROM source_document_versions WHERE r2_original_key IN (?, ?) OR r2_extracted_key IN (?, ?)",
  ).get(...keys, ...keys) as { n: number }).n;
  {
    const state = await setup();
    try {
      const completeCommit = delayCommit(state.database);
      const extraction = extractHtmlDocument(page);
      const failure = await captureAdmittedSource({ DB: state.database.asD1(), RAW_STORE: state.r2.store }, captureInput(page, extraction))
        .then(() => assert.fail("an outcome-uncertain capture must not report success"), (error: SourceCaptureError) => error);
      assert.equal(failure.code, "storage_reconciliation_required", "an ambiguous dispatched batch is a reconciliation stop");
      assert.equal(deletes(state), 0, "no deletion after the batch was dispatched");
      const identity = failure.reconciliation!;
      assert.ok(identity, "the reconciliation identity is carried");
      assert.match(identity.cause, /commit outstanding/);
      assert.equal(referencing(state.database, [identity.r2OriginalKey, identity.r2ExtractedKey]), 0, "while outstanding, no reference is visible");
      await completeCommit();
      const committed = versions(state.database).find((row) => row.id === identity.sourceDocumentVersionId)!;
      assert.deepEqual([committed.r2_original_key, committed.r2_extracted_key], [identity.r2OriginalKey, identity.r2ExtractedKey]);
      assert.equal(hash(state.r2.objects.get(identity.r2OriginalKey!)!.body), hash(page), "the committed original exists, bytes unchanged");
      assert.equal(hash(state.r2.objects.get(identity.r2ExtractedKey!)!.body), hash(JSON.stringify(extraction)), "the committed extraction exists, bytes unchanged");
      assert.equal(state.r2.objects.size, 4);
      assert.equal(deletes(state), 0);
      preserved(state, "R3 delayed commit");
    } finally {
      state.database.close();
    }
  }
  // The same ambiguity through the Queue consumer: acknowledged and never retried.
  {
    const database = new SQLiteD1();
    const realFetch = globalThis.fetch;
    try {
      const messages: unknown[] = [];
      await admitAndQueueManualCapture({ DB: database.asD1(), KNOWLEDGE_PROCESSING_QUEUE: { send: async (message: unknown) => { messages.push(message); } } } as never, {
        url, copyrightStorageMode: "private_full_text", correlationId: "r3-delayed-commit",
      });
      const r2 = bucket();
      const completeCommit = delayCommit(database);
      globalThis.fetch = (async () => new Response(page, { status: 200, headers: { "Content-Type": "text/html" } })) as typeof fetch;
      let retries = 0, acknowledgements = 0;
      await consumeKnowledgeCaptureBatch({
        queue: "test", messages: [{ body: messages[0], ack: () => { acknowledgements++; }, retry: () => { retries++; } }],
      } as unknown as MessageBatch<never>, { DB: database.asD1(), RAW_STORE: r2.store as never });
      globalThis.fetch = realFetch;
      assert.deepEqual({ retries, acknowledgements }, { retries: 0, acknowledgements: 1 }, "a reconciliation stop is never retried");
      const job = database.sqlite.prepare("SELECT state, error_code FROM knowledge_processing_jobs WHERE job_kind = 'capture_source'").get() as Record<string, string>;
      assert.deepEqual({ ...job }, { state: "failed", error_code: "storage_reconciliation_required" });
      assert.equal(r2.operations.filter((operation) => operation.op === "delete").length, 0);
      await completeCommit();
      const committed = database.sqlite.prepare("SELECT r2_original_key, r2_extracted_key FROM source_document_versions").get() as Record<string, string>;
      assert.equal(hash(r2.objects.get(committed.r2_original_key)!.body), hash(page));
      assert.ok(r2.objects.has(committed.r2_extracted_key));
    } finally {
      globalThis.fetch = realFetch;
      database.close();
    }
  }

  // D. Overlapping attempts: one committed version; the other attempt removes only its own objects.
  {
    const state = await setup();
    try {
      // Both attempts pass the version lookup before either uploads or commits.
      const arrived = new Set<string>();
      let release!: () => void;
      const bothArrived = new Promise<void>((resolve) => { release = resolve; });
      const overlapping = {
        put: async (key: string, value: string, options?: unknown) => {
          arrived.add(key.split("/").slice(0, -1).join("/"));
          if (arrived.size >= 2) release();
          await bothArrived;
          return state.r2.store.put(key, value as never, options as never);
        },
        delete: state.r2.store.delete,
      } as unknown as Pick<R2Bucket, "put" | "delete">;
      const environment = { DB: state.database.asD1(), RAW_STORE: overlapping };
      const variant = page.replace("</body>", "\n</body>");
      const [first, second] = await Promise.all([
        captureAdmittedSource(environment, captureInput(page, extractHtmlDocument(page))),
        captureAdmittedSource(environment, captureInput(variant, extractHtmlDocument(variant))),
      ]);
      assert.equal(first.sourceDocumentVersionId, second.sourceDocumentVersionId, "both attempts are the same normalized version");
      assert.deepEqual([first.r2OriginalKey, first.r2ExtractedKey], [second.r2OriginalKey, second.r2ExtractedKey], "both report the committed keys");
      const rows = versions(state.database);
      assert.equal(rows.length, 2);
      const committed = rows.find((row) => row.id === first.sourceDocumentVersionId)!;
      assert.equal(first.r2OriginalKey, committed.r2_original_key);
      assert.equal(state.r2.operations.filter((operation) => operation.op === "put").length, 6, "both attempts uploaded: the overlap was exercised");
      assert.equal(state.r2.objects.size, 4, "the losing attempt's objects were removed; the winner's and release-E's remain");
      assert.ok(state.r2.operations.every((operation) => operation.op === "delete" || !operation.replaced), "no attempt overwrote another's object");
      preserved(state, "D");
      // A later failing attempt cannot touch the committed version's objects.
      failNextBatch(state.database);
      const later = page.replace("</html>", "<!-- later -->\n</html>");
      await assert.rejects(() => captureAdmittedSource(environment, captureInput(later, extractHtmlDocument(later))));
      assert.ok(state.r2.objects.has(String(committed.r2_original_key)) && state.r2.objects.has(String(committed.r2_extracted_key)));
    } finally {
      state.database.close();
    }
  }
}

await canonicalLinkPolicyTests();
await anthropicRegressionTests();
await versionSeparationAndReuseTests();
await observationChronologyTests();
await planPolicyBindingTests();
migrationPreservationTests();
primaryHeadingContainerTests();
eligibleHeadingContainerTests();
await originalLocatorTests();
await captureUpgradePreservationTests();
console.log("normalized_content_v3 identity, reference drift, plan, authority, and v1/v2 preservation tests passed");
