import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  HISTORY_SECRET_PATTERNS, patchReader, readGitStream, recordReader, scanGitHistory,
} from "../scripts/history-scan.mjs";

const samples = [
  "sk-" + "A1b_".repeat(8),
  "gh" + "p_" + "Ab12".repeat(9),
  "AKIA" + "B1C2".repeat(4),
  "-----BEGIN RSA " + "PRIVATE KEY-----",
];
const legacy = ["log", "-p", "--all", "--no-ext-diff", "--", ".", ":!package-lock.json"];
const objectId = "a".repeat(40);
const header = `commit ${objectId}\nAuthor: Review <review@example.test>\nDate:   Thu Jan 1 00:00:00 1970 +0000\n\n`;
const coverage = () => ({ bytesReceived: 0, bytesExamined: 0, linesExamined: 0, commitsExamined: 0, binaryPlaceholders: 0 });

function fixture(t, objectFormat = "sha1") {
  const cwd = mkdtempSync(join(tmpdir(), "trace-history-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (args, options) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], ...options });
  git(["init", "--quiet", "--initial-branch=main", `--object-format=${objectFormat}`]);
  git(["config", "user.name", "Review"]);
  git(["config", "user.email", "review@example.test"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "core.autocrlf", "false"]);
  const write = (name, bytes) => writeFileSync(join(cwd, name), bytes);
  const commit = (message) => {
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", message]);
  };
  return { cwd, git, write, commit };
}

async function withPatchOutput(transform, run) {
  const original = childProcess.spawn;
  let reads = 0;
  childProcess.spawn = (command, args, options) => {
    if (command !== "git" || !args.includes("--format=medium")) return original(command, args, options);
    const bytes = execFileSync(command, args, { cwd: options.cwd, env: options.env, maxBuffer: 8 * 1024 * 1024 });
    reads++;
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.unref = () => {};
    child.kill = () => { globalThis.setImmediate(() => child.emit("close", null, "SIGTERM")); return true; };
    globalThis.setImmediate(() => { child.stdout.end(transform(bytes, reads)); child.stderr.end(); globalThis.setImmediate(() => child.emit("close", 0, null)); });
    return child;
  };
  syncBuiltinESMExports();
  try { return await run(() => reads); }
  finally { childProcess.spawn = original; syncBuiltinESMExports(); }
}

test("R3A: two identical reads clipped after the file header cannot look clean", async (t) => {
  const repo = fixture(t);
  repo.write("finding.txt", samples[3] + "\n"); repo.commit("ordinary message");
  const complete = await scanGitHistory(repo);
  assert.equal(complete.ok, true, complete.failure); assert.deepEqual(complete.findings, [3]);
  await withPatchOutput((bytes) => {
    const start = bytes.indexOf("diff --git ");
    assert.ok(start >= 0); return bytes.subarray(0, bytes.indexOf(10, start) + 1);
  }, async (reads) => {
    const result = await scanGitHistory(repo);
    t.diagnostic(JSON.stringify({ reads: reads(), ok: result.ok, findings: result.findings, failure: result.failure }));
    assert.equal(result.ok, false, "An expected changed text file with no content hunk is incomplete, even when both reads agree");
    assert.deepEqual(result.findings, []);
  });
});

test("R3A: missing content, partial hunks and omitted later hunks fail independently", async (t) => {
  const repo = fixture(t);
  const lines = Array.from({ length: 100 }, (_, i) => `ordinary line ${i}`);
  repo.write("text.txt", lines.join("\n") + "\n"); repo.commit("clean base");
  lines[10] = "ordinary edited line"; lines[80] = samples[3];
  repo.write("text.txt", lines.join("\n") + "\n"); repo.commit("two separate edits");
  const complete = await scanGitHistory(repo); assert.equal(complete.ok, true, complete.failure); assert.deepEqual(complete.findings, [3]);
  const variants = {
    "no content hunk": bytes => bytes.subarray(0, bytes.indexOf("@@ ")),
    "inside hunk": bytes => bytes.subarray(0, bytes.indexOf(10, bytes.indexOf("@@ ")) + 1),
    "later hunk omitted": bytes => {
      const second = bytes.indexOf("\n@@ ", bytes.indexOf("@@ ") + 3) + 1;
      assert.ok(second > 0); const next = bytes.indexOf("\ncommit ", second);
      return Buffer.concat([bytes.subarray(0, second), next < 0 ? Buffer.alloc(0) : bytes.subarray(next + 1)]);
    },
    "malformed hunk": bytes => Buffer.from(bytes.toString().replace(/@@ -\d+,\d+/, "@@ -1,invalid")),
  };
  for (const [name, transform] of Object.entries(variants)) await withPatchOutput(transform, async () => {
    const result = await scanGitHistory(repo); assert.equal(result.ok, false, name); t.diagnostic(`${name}: ${result.failure}`);
  });
});

test("R3A: omission of an entire later expected file fails", async (t) => {
  const repo = fixture(t); repo.write("a.txt", "ordinary\n"); repo.write("z.txt", samples[3] + "\n"); repo.commit("two files");
  await withPatchOutput(bytes => {
    const second = bytes.indexOf("diff --git ", bytes.indexOf("diff --git ") + 1); assert.ok(second > 0); return bytes.subarray(0, second);
  }, async () => { const result = await scanGitHistory(repo); assert.equal(result.ok, false); assert.deepEqual(result.findings, []); });
});

test("R3A: rename-only, mode-only, empty, binary and no-newline cases remain valid", async (t) => {
  const repo = fixture(t); repo.write("plain", "ordinary\n"); repo.write("old name😀.txt", "unicode path\n"); repo.write("empty", ""); repo.write("binary", Buffer.from([0, 1, 2])); repo.commit("root");
  renameSync(join(repo.cwd, "old name😀.txt"), join(repo.cwd, "new name😀.txt")); repo.commit("rename only");
  repo.git(["update-index", "--chmod=+x", "plain"]); repo.git(["commit", "--quiet", "-m", "mode only"]);
  rmSync(join(repo.cwd, "empty")); repo.write("new-empty", ""); repo.commit("empty identities");
  repo.write("binary", Buffer.from([0, 3, 4])); repo.write("no-newline", "ordinary final line"); repo.commit("binary and no newline");
  for (const quote of ["true", "false"]) {
    repo.git(["config", "core.quotePath", quote]);
    const result = await scanGitHistory(repo); assert.equal(result.ok, true, result.failure); assert.deepEqual(result.findings, []);
    assert.equal(result.binaryPlaceholders, 2); t.diagnostic(`quotePath=${quote}; ${result.expectedPatchSections} verified sections`);
  }
});

test("R3A: copy-only representation binds paths and unchanged object identity", (t) => {
  const repo = fixture(t); repo.write("original.txt", "ordinary\n"); repo.commit("root"); repo.write("copy.txt", "ordinary\n"); repo.commit("copy");
  const id = repo.git(["rev-parse", "HEAD"]).toString().trim(), blob = repo.git(["rev-parse", "HEAD:copy.txt"]).toString().trim();
  const metadata = repo.git(["log", "-1", "--raw", "--numstat", "--no-abbrev", "--find-copies-harder", "-C"]).toString();
  assert.match(metadata, /C100/);
  const patch = repo.git(["log", "-1", "--format=medium", "--date=default", "--no-abbrev-commit", "--full-index", "--no-color", "--find-copies-harder", "-C", "-p"]);
  const contract = { files: 1, changes: [{ commit: id, oldMode: "100644", newMode: "100644", oldId: blob, newId: blob, status: "C100", additions: 0, deletions: 0, binary: false, paths: [Buffer.from("original.txt"), Buffer.from("copy.txt")] }] };
  const reader = patchReader(/^[0-9a-f]{40}$/, coverage(), new Set(), contract); reader.write(patch); reader.end();
  reader.verify({ commits: 1, identity: createHash("sha256").update(id).digest("hex") }, contract);
});

test("R3A: changed refs fail closed even when both pinned patch reads agree", async (t) => {
  const repo = fixture(t); repo.write("plain", "ordinary\n"); repo.commit("root");
  await withPatchOutput((bytes, read) => { if (read === 1) repo.git(["update-ref", "refs/heads/late", "HEAD"]); return bytes; }, async () => {
    const result = await scanGitHistory(repo); assert.equal(result.ok, false); assert.match(result.failure, /selection changed/);
  });
});

test("R3A: mixed text/binary type changes and gitlinks preserve valid representations", async (t) => {
  const repo = fixture(t); repo.write("plain", "ordinary\n"); repo.commit("root");
  const id = repo.git(["rev-parse", "HEAD"]).toString().trim();
  repo.git(["update-index", "--add", "--cacheinfo", `160000,${id},sub`]); repo.git(["commit", "--quiet", "-m", "gitlink"]);
  const blob = repo.git(["rev-parse", "HEAD:plain"]).toString().trim();
  repo.git(["update-index", "--cacheinfo", `120000,${blob},plain`]); repo.git(["commit", "--quiet", "-m", "symlink type"]);
  repo.write("plain", Buffer.from([0, 1, 2])); repo.commit("binary type");
  const result = await scanGitHistory(repo); assert.equal(result.ok, true, result.failure);
});

test("byte framing copies small tails and stops immediately on both overflow shapes", () => {
  const lines = [];
  const reader = recordReader(10, 16, (line) => lines.push(line.toString("utf8")));
  const source = Buffer.from("abc\nshort");
  reader.write(source);
  source.fill(0);
  reader.write(Buffer.from("\n"));
  assert.deepEqual(lines, ["abc", "short"]);

  reader.write(Buffer.from("😀".repeat(4)));
  assert.throws(() => reader.write(Buffer.from("x\nclean\n")), /exceeded 16 bytes/);
  reader.clear();
  assert.throws(() => reader.write(Buffer.from("😀".repeat(5) + "\nclean\n")), /exceeded 16 bytes/);
  assert.deepEqual(lines, ["abc", "short"]);
  reader.write(Buffer.from([0xe2, 0x82]));
  assert.throws(() => reader.end(), /inside a record/);
});

test("all four rules match the buffered oracle at arbitrary chunk boundaries", () => {
  const bytes = Buffer.concat([
    Buffer.from(header + `    x${samples[0]}\n    😀 ${samples[0]}\n    ${samples[1]}\n    ${samples[2]}\n`),
    Buffer.from([0x20, 0x20, 0x20, 0x20, 0xff, 0xe2]),
    Buffer.from(samples[3] + "\n"),
  ]);
  const expected = HISTORY_SECRET_PATTERNS.flatMap((rule, index) => rule.test(bytes.toString("utf8")) ? [index] : []);
  assert.deepEqual(expected, [0, 1, 2, 3]);
  for (let step = 1; step <= bytes.length; step += 1) {
    const findings = new Set();
    const stats = coverage();
    const reader = patchReader(/^[0-9a-f]{40}$/, stats, findings);
    for (let offset = 0; offset < bytes.length; offset += step) reader.write(bytes.subarray(offset, offset + step));
    reader.end();
    assert.deepEqual([...findings].sort(), expected);
    assert.equal(stats.bytesExamined, bytes.length);
  }
});

test("clipped output and missing metadata, files, or commits fail verification", () => {
  const make = () => patchReader(/^[0-9a-f]{40}$/, coverage(), new Set());
  const incomplete = make();
  incomplete.write(Buffer.from(header + "    clipped"));
  assert.throws(() => incomplete.end(), /inside a record/);
  const hunk = make();
  hunk.write(Buffer.from(header + "diff --git a/x b/x\n@@ -0,0 +1,2 @@\n+one\n"));
  assert.throws(() => hunk.end(), /inside a commit or patch hunk/);
  const omitted = make();
  omitted.write(Buffer.from(header));
  omitted.end();
  const commits = {
    commits: 1, identity: createHash("sha256").update(objectId).digest("hex"),
  };
  assert.throws(() => omitted.verify(commits, 1), /file traversal/);
  const empty = make();
  empty.end();
  assert.throws(() => empty.verify({ commits: 1 }, 0), /commit traversal/);
  const metadata = make();
  metadata.write(Buffer.from(header + "    original message\n\nNotes:\n    example\n"));
  metadata.end();
  const withoutNotes = make();
  withoutNotes.write(Buffer.from(header + "    original message\n"));
  withoutNotes.end();
  assert.notEqual(withoutNotes.verify(commits, 0), metadata.verify(commits, 0));
});

test("stream success waits for process close, and fatal results wait for termination", async () => {
  async function run(script, disrupt, timeoutMs = 5000) {
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let closed = false;
    child.on("close", () => { closed = true; });
    const reader = recordReader(10, 64, () => {});
    const result = readGitStream([], { reader, spawnImpl: () => child, timeoutMs });
    disrupt?.(child);
    try { await result; } finally { assert.equal(closed, true); }
  }
  await run("process.stdout.end('ok\\n'); setTimeout(() => {}, 40)");
  await assert.rejects(run("process.stdout.end('ok\\n'); setTimeout(() => {}, 1000)",
    (child) => child.stdout.destroy()), /stdout closed before EOF/);
  await assert.rejects(run("process.stdout.end('ok\\n'); setTimeout(() => {}, 1000)",
    (child) => child.stderr.destroy()), /stderr closed before EOF/);
  await assert.rejects(run("process.stdout.end('ok\\n'); setTimeout(() => {}, 1000)",
    (child) => child.stderr.destroy(new Error("synthetic stream error"))), /stderr stream failed/);
  await assert.rejects(run("console.error('bad data'); setTimeout(() => {}, 1000)"), /diagnostic on stderr/);
  await assert.rejects(run("process.stdout.end('partial')"), /inside a record/);
  await assert.rejects(run("process.stdout.write('x'.repeat(1000)); setTimeout(() => {}, 1000)"), /exceeded 64 bytes/);
  await assert.rejects(run("process.exitCode = 4"), /exited unsuccessfully/);
  await assert.rejects(run("setTimeout(() => {}, 1000)", undefined, 40), /timed out/);
});

test("roots, file removal, notes, colour, and forged counters", async (t) => {
  const repo = fixture(t);
  repo.write("first.txt", samples[0] + "\n");
  repo.write("package-lock.json", samples[2] + "\n");
  repo.commit(`root\n\ncommit ${objectId}\nBinary files a/fake and b/fake differ`);
  repo.git(["notes", "add", "-m", samples[1]]);
  repo.write("second.txt", "clean\n");
  repo.commit("ordinary successor");
  repo.git(["config", "color.ui", "always"]);
  repo.git(["config", "color.diff", "always"]);
  repo.git(["config", "log.showRoot", "false"]);
  repo.git(["config", "format.pretty", "oneline"]);
  const result = await scanGitHistory(repo);
  assert.equal(result.ok, true, result.failure);
  assert.deepEqual(result.findings, [0, 1]);
  assert.equal(result.commitsExamined, 3);
  assert.equal(result.mergeCommitsTraversed, 0);
  assert.equal(result.binaryPlaceholders, 0);
  assert.equal(result.bytesReceived, result.bytesExamined);
});

test("diff attributes, text converters, thresholds, and grafts fail closed", async (t) => {
  const repo = fixture(t);
  repo.write("root.txt", samples[0] + "\n");
  repo.commit("root");
  repo.git(["config", "core.bigFileThreshold", "1"]);
  assert.match((await scanGitHistory(repo)).failure, /patch-affecting/);
  repo.git(["config", "--unset", "core.bigFileThreshold"]);
  repo.write(".git/info/attributes", "*.txt -diff\n");
  assert.match((await scanGitHistory(repo)).failure, /active Git diff attribute/);
  repo.git(["config", "diff.review.textconv", "this-executable-must-never-run"]);
  repo.write(".git/info/attributes", "*.txt diff=review\n");
  assert.match((await scanGitHistory(repo)).failure, /active Git diff attribute/);
  repo.write(".git/info/attributes", "");
  repo.write(".git/info/grafts", "malformed\n");
  assert.match((await scanGitHistory(repo)).failure, /grafted/);
});

test("SHA-256 history and real merge/binary coverage", async (t) => {
  const repo = fixture(t, "sha256");
  repo.write("root.txt", "ordinary\n");
  repo.commit("root");
  repo.git(["checkout", "--quiet", "-b", "side"]);
  repo.write("side.txt", samples[2] + "\n");
  repo.commit("branch change");
  repo.git(["checkout", "--quiet", "main"]);
  repo.write("binary", Buffer.concat([Buffer.from([0]), Buffer.from(samples[1])]));
  repo.commit("binary placeholder");
  repo.git(["merge", "--quiet", "--no-ff", "--no-commit", "side"]);
  repo.write("resolution.txt", samples[3] + "\n");
  repo.commit("merge resolution");
  const result = await scanGitHistory(repo);
  assert.equal(result.ok, true, result.failure);
  assert.equal(result.commitsExamined, 4);
  assert.equal(result.mergeCommitsTraversed, 1);
  assert.equal(result.binaryPlaceholders, 1);
  assert.equal(result.reachableBlobsExamined, 0);
  assert.deepEqual(result.findings, [2]);
});

test("clean selected history, including a valid empty selection", async (t) => {
  const repo = fixture(t);
  const unborn = await scanGitHistory(repo);
  assert.equal(unborn.ok, true, unborn.failure); assert.equal(unborn.commitsExamined, 0);
  repo.write("package-lock.json", samples[2] + "\n");
  repo.commit("excluded root");
  const empty = await scanGitHistory(repo);
  assert.equal(empty.ok, true, empty.failure);
  assert.equal(empty.commitsExamined, 0);
  assert.equal(empty.bytesExamined, 0);
  repo.write("clean.txt", "ordinary\n");
  repo.commit("clean");
  const clean = await scanGitHistory(repo);
  assert.equal(clean.ok, true, clean.failure);
  assert.equal(clean.commitsExamined, 1);
  assert.deepEqual(clean.findings, []);
});

test("binary renames and file type changes reconcile with the file traversal", async (t) => {
  const repo = fixture(t);
  repo.write("old.bin", Buffer.from([0, 1, 2]));
  repo.write("plain", "ordinary\n");
  repo.commit("root");
  renameSync(join(repo.cwd, "old.bin"), join(repo.cwd, "new.bin"));
  repo.commit("rename unchanged binary");
  const object = repo.git(["rev-parse", "HEAD:plain"]).toString().trim();
  repo.git(["update-index", "--cacheinfo", `120000,${object},plain`]);
  repo.git(["commit", "--quiet", "-m", "change file type"]);
  const result = await scanGitHistory(repo);
  assert.equal(result.ok, true, result.failure);
  assert.equal(result.commitsExamined, 3);
  assert.equal(result.binaryPlaceholders, 1);
  assert.deepEqual(result.findings, []);
});

test("clean and violating history over the legacy 64 MiB ceiling", { skip: !process.env.TRACE_HISTORY_STRESS }, async (t) => {
  const repo = fixture(t);
  const line = "ordinary large history line ".repeat(4) + "\n";
  for (let index = 0; index < 3; index += 1) {
    repo.write(`file-${index}.txt`, line.repeat(Math.ceil(23 * 1024 * 1024 / line.length)));
    repo.commit(`ordinary file ${index}`);
  }
  assert.throws(() => repo.git(legacy, { maxBuffer: 64 * 1024 * 1024 }), { code: "ENOBUFS" });
  globalThis.gc?.();
  await setImmediate();
  const baseline = process.memoryUsage.rss();
  let peak = baseline;
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 5);
  let clean;
  try { clean = await scanGitHistory(repo); } finally { clearInterval(sampler); }
  assert.equal(clean.ok, true, clean.failure);
  assert.deepEqual(clean.findings, []);
  assert.ok(clean.bytesExamined > 64 * 1024 * 1024);
  t.diagnostic(`Scan examined ${clean.bytesExamined} bytes. Sampled Node RSS grew by ${((peak - baseline) / 1048576).toFixed(2)} MiB.`);
  repo.write("finding.txt", samples[3] + "\n");
  repo.commit("synthetic violation");
  const violating = await scanGitHistory(repo);
  assert.equal(violating.ok, true, violating.failure);
  assert.deepEqual(violating.findings, [3]);
});
