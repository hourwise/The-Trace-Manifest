import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

export const HISTORY_SECRET_PATTERNS = Object.freeze([
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{32,}/,
  /gh[pousr]_[A-Za-z0-9]{36,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
]);

const PATHS = ["--", ".", ":!package-lock.json"];
const GIT = ["--no-pager", "--no-replace-objects"];
const LOG = ["log", "--topo-order", "--root", "--no-diff-merges",
  "--no-color", "--no-decorate", "--no-show-signature", "--no-ext-diff", "--no-textconv",
  "--ignore-submodules=none", "--submodule=short"];
const patchLog = (options) => [...LOG, "--format=medium", "--date=default", "--no-abbrev-commit", "--full-index", "--show-notes", "-p", ...options.revisions, ...PATHS];
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
const GIT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CHANGE_METADATA = 16 * 1024 * 1024;
const MAX_PATCH_SECTIONS = 65536;

// Copy only the pending record into owned storage. A one-byte slice of a large
// input chunk must never keep the producer's backing allocation alive.
export function recordReader(delimiter, limit, onRecord) {
  let pending = Buffer.alloc(0);
  let used = 0;
  function append(segment) {
    if (used + segment.length > limit) throw new Error(`Git record exceeded ${limit} bytes`);
    if (pending.length < used + segment.length) {
      const next = Buffer.allocUnsafe(Math.min(limit, Math.max(used + segment.length, pending.length * 2, 256)));
      pending.copy(next, 0, 0, used);
      pending = next;
    }
    segment.copy(pending, used);
    used += segment.length;
  }
  return {
    write(chunk) {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(delimiter, start);
        if (end < 0) {
          append(chunk.subarray(start));
          break;
        }
        const segment = chunk.subarray(start, end);
        if (used + segment.length > limit) throw new Error(`Git record exceeded ${limit} bytes`);
        if (used === 0) {
          onRecord(segment);
        } else {
          append(segment);
          onRecord(pending.subarray(0, used));
          used = 0;
        }
        start = end + 1;
      }
    },
    end() {
      if (used !== 0) throw new Error("Git output ended inside a record");
    },
    clear() {
      pending = Buffer.alloc(0);
      used = 0;
    },
  };
}

export function readGitStream(args, { cwd, env, reader, spawnImpl = spawn, timeoutMs = GIT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl("git", [...GIT, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let failure;
    let stdoutEnded = false;
    let stderrEnded = false;
    let cleanup;
    let forceKill;

    function settle(error) {
      clearTimeout(deadline);
      clearTimeout(forceKill);
      clearTimeout(cleanup);
      reader.clear();
      if (error) reject(error);
      else resolve();
    }

    function kill(signal) {
      try { child.kill(signal); } catch { /* The cleanup deadline still applies. */ }
    }

    function fail(error) {
      if (failure) return;
      failure = error;
      reader.clear();
      kill("SIGTERM");
      child.stdout.destroy();
      child.stderr.destroy();
      forceKill = setTimeout(() => kill("SIGKILL"), 1000);
      cleanup = setTimeout(() => {
        child.unref?.();
        settle(new Error(`${failure.message}; Git termination could not be confirmed`));
      }, 5000);
    }

    const deadline = setTimeout(() => fail(new Error("Git scan timed out")), timeoutMs);
    child.on("error", () => fail(new Error("Git process failed")));
    child.stdout.on("data", (chunk) => {
      if (failure) return;
      try { reader.write(chunk); } catch (error) { fail(error); }
    });
    child.stderr.on("data", () => fail(new Error("Git reported a diagnostic on stderr")));
    for (const [name, stream] of [["stdout", child.stdout], ["stderr", child.stderr]]) {
      let ended = false;
      stream.on("error", () => fail(new Error(`Git ${name} stream failed`)));
      stream.on("close", () => {
        if (!ended) fail(new Error(`Git ${name} closed before EOF`));
      });
      stream.on("end", () => {
        ended = true;
        if (failure) return;
        if (name === "stdout") {
          stdoutEnded = true;
          try { reader.end(); } catch (error) { fail(error); }
        } else {
          stderrEnded = true;
        }
      });
    }
    child.on("close", (code, signal) => {
      if (failure) settle(failure);
      else if (signal || code !== 0) settle(new Error(`Git exited unsuccessfully (${signal ?? code})`));
      else if (!stdoutEnded || !stderrEnded) settle(new Error("Git closed before both streams reached EOF"));
      else settle();
    });
  });
}

function gitMetadata(args, options, input) {
  const result = spawnSync("git", [...GIT, ...args], {
    ...options, input, timeout: Math.min(15000, options.metadataDeadline ? Math.max(1, options.metadataDeadline - Date.now()) : 15000), maxBuffer: MAX_METADATA_BYTES, windowsHide: true,
  });
  if (result.error || result.status !== 0 || result.stderr.length !== 0) {
    throw new Error(`Git metadata check failed (${args[0]})`);
  }
  return result.stdout;
}

function checkRepository(options) {
  const overrides = /^(?:GIT_(?:DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|GRAFT_FILE|SHALLOW_FILE|REPLACE_REF_BASE|ATTR_SOURCE|DIFF_OPTS|CONFIG|NO_REPLACE_OBJECTS)|GIT_(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/i;
  if (Object.keys(options.env).some((key) => overrides.test(key))) {
    throw new Error("Unsupported Git environment override for history scanning");
  }
  const keys = gitMetadata(["config", "--includes", "--name-only", "--null", "--list"], options)
    .toString("utf8").split("\0");
  const unsupported = keys.find((key) =>
    /^(?:core\.bigfilethreshold|log\.(?:follow|diffmerges)|extensions\.partialclone|remote\..+\.promisor|diff\.unspecified\.textconv)$/i.test(key)
    || (/^diff\./i.test(key) && !/^diff\..+\.textconv$/i.test(key)));
  if (unsupported) throw new Error("Unsupported patch-affecting Git configuration");

  const [shallow, format, grafts] = gitMetadata([
    "rev-parse", "--is-shallow-repository", "--show-object-format",
    "--path-format=absolute", "--git-path", "info/grafts",
  ], options).toString("utf8").trimEnd().split("\n");
  const idLength = { sha1: 40, sha256: 64 }[format];
  if (shallow !== "false" || !idLength || !grafts || existsSync(grafts)
      || gitMetadata(["for-each-ref", "--count=1", "--format=%(refname)", "refs/replace/"], options).length) {
    throw new Error("Unsupported shallow, grafted, replaced, or unknown Git history");
  }
  return { isId: new RegExp(`^[0-9a-f]{${idLength}}$`), idLength };
}

function selection(options, isId) {
  const refs = gitMetadata(["for-each-ref", "--format=%(refname) %(objectname)"], options);
  const ids = refs.toString("utf8").trimEnd().split("\n").filter(Boolean).map((line) => {
    const match = /^(refs\/\S+) ([0-9a-f]+)$/.exec(line);
    if (!match || !isId.test(match[2])) throw new Error("Malformed Git ref selection");
    return match[2];
  });
  const head = spawnSync("git", [...GIT, "rev-parse", "--verify", "--quiet", "HEAD"], {
    cwd: options.cwd, env: options.env, timeout: 15000, maxBuffer: MAX_METADATA_BYTES, windowsHide: true,
  });
  if (head.error || head.stderr.length || ![0, 1].includes(head.status)) throw new Error("Git HEAD selection failed");
  const headId = head.stdout.toString("ascii").trimEnd();
  if ((head.status === 0 && !isId.test(headId)) || (head.status === 1 && headId)) throw new Error("Malformed Git HEAD selection");
  if (headId) ids.push(headId);
  const revisions = [...new Set(ids)].sort();
  if (revisions.join(" ").length > 24 * 1024) throw new Error("Git selection exceeds the bounded argument budget");
  return { revisions, identity: createHash("sha256").update(refs).update("\0" + headId).digest("hex") };
}

async function expectedPatches(options, isId, commits) {
  options = { ...options, metadataDeadline: Date.now() + GIT_TIMEOUT_MS };
  let files = 0;
  let paths = [];
  let pathBytes = 0;
  const changes = [];
  let raw = [], stats = [], pending = null, commit = "", metadataBytes = 0;
  let metadataCommits = 0;
  const identity = createHash("sha256");
  const zero = "0".repeat(options.idLength);
  function checkAttributes() {
    if (!paths.length) return;
    const result = gitMetadata(["check-attr", "-z", "--stdin", "diff"], options, Buffer.concat(paths))
      .toString("latin1").split("\0");
    if (result.length !== paths.length * 3 + 1 || result.at(-1) !== "") {
      throw new Error("Incomplete Git diff attribute report");
    }
    for (const [index, path] of paths.entries()) {
      if (result[index * 3] !== path.toString("latin1", 0, path.length - 1)
          || result[index * 3 + 1] !== "diff" || result[index * 3 + 2] !== "unspecified") {
        throw new Error("An active Git diff attribute can change history coverage");
      }
    }
    paths = [];
    pathBytes = 0;
  }
  function queuePath(path) {
    if (!path.length) throw new Error("Missing path in Git change list");
    const terminated = Buffer.alloc(path.length + 1);
    path.copy(terminated);
    paths.push(terminated);
    pathBytes += terminated.length;
    if (pathBytes >= 32 * 1024) checkAttributes();
  }
  function add(change) {
    if (changes.length >= MAX_PATCH_SECTIONS) throw new Error("Git change contract exceeds the section budget");
    changes.push(change); files++;
  }
  function typeStat(change, adding) {
    if (Date.now() >= options.metadataDeadline) throw new Error("Git change metadata timed out");
    // A type change is rendered as a deletion and addition. Obtain each side's
    // own numstat, so mixed text/binary type changes cannot hide a text side.
    let name;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(change.paths[0]); }
    catch { throw new Error("Unsupported non-UTF-8 type-change path"); }
    const emptyTree = createHash(options.idLength === 40 ? "sha1" : "sha256").update("tree 0\0").digest("hex");
    const pair = adding ? [emptyTree, commit] : [commit + "^", emptyTree];
    const result = gitMetadata(["diff-tree", "-r", "--no-commit-id", "--numstat", "-z", "--no-renames",
      "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--submodule=short", ...pair, "--", ":(literal)" + name], options);
    const end = result.indexOf(0);
    if (end !== result.length - 1) throw new Error("Incomplete type-change numstat");
    const stat = parseStat(result.subarray(0, end));
    if (!stat.paths[0]?.equals(change.paths[0])) throw new Error("Type-change path identity disagrees");
    return stat;
  }
  function finishCommit() {
    if (pending || raw.length !== stats.length) throw new Error("Incomplete raw/numstat change metadata");
    for (let index = 0; index < raw.length; index++) {
      if (Date.now() >= options.metadataDeadline) throw new Error("Git change metadata timed out");
      const change = raw[index], stat = stats[index];
      if (change.paths.length !== stat.paths.length || change.paths.some((p, i) => !p.equals(stat.paths[i]))) throw new Error("Raw and numstat paths disagree");
      if (!stat.binary && !stat.additions && !stat.deletions && ["A", "D"].includes(change.status)) {
        const emptyBlob = createHash(options.idLength === 40 ? "sha1" : "sha256").update("blob 0\0").digest("hex");
        if ((change.status === "A" ? change.newId : change.oldId) !== emptyBlob) throw new Error("Zero-line add/delete does not identify an empty blob");
      }
      for (const p of change.paths) queuePath(p);
      if (change.status === "T") {
        add({ ...change, ...typeStat(change, false), commit, status: "D", newMode: "000000", newId: zero });
        add({ ...change, ...typeStat(change, true), commit, status: "A", oldMode: "000000", oldId: zero });
      } else add({ ...change, ...stat, commit });
    }
    raw = []; stats = [];
  }
  function parseStat(record) {
    const first = record.indexOf(9), second = record.indexOf(9, first + 1);
    const added = record.toString("ascii", 0, first), removed = record.toString("ascii", first + 1, second);
    if (first < 0 || second < 0 || !/^(?:\d+|-)$/.test(added) || !/^(?:\d+|-)$/.test(removed) || (added === "-") !== (removed === "-")) throw new Error("Malformed Git numstat");
    const binary = added === "-";
    const additions = binary ? null : Number(added), deletions = binary ? null : Number(removed);
    if (!binary && (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions))) throw new Error("Git numstat exceeds numeric limits");
    const name = record.subarray(second + 1);
    return { additions, deletions, binary, paths: name.length ? [Buffer.from(name)] : [] };
  }
  const reader = recordReader(0, 64 * 1024, (record) => {
    metadataBytes += record.length + 1;
    if (metadataBytes > MAX_CHANGE_METADATA) throw new Error("Git change metadata exceeds the byte budget");
    if (pending) {
      if (!record.length) throw new Error("Missing path in change metadata");
      pending.value.paths.push(Buffer.from(record));
      if (--pending.remaining === 0) pending = null;
      return;
    }
    const value = record.toString("latin1").replace(/^\n+/, "");
    if (!value) return;
    if (value.startsWith("COMMIT ")) {
      finishCommit(); commit = value.slice(7);
      if (!isId.test(commit)) throw new Error("Malformed change commit identity");
      metadataCommits++; identity.update(commit); return;
    }
    if (!commit) throw new Error("Change metadata precedes commit identity");
    const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADT]|[MRC]\d*)$/.exec(value);
    if (match) {
      if (!isId.test(match[3]) || !isId.test(match[4])) throw new Error("Invalid raw object identity");
      const change = { oldMode: match[1], newMode: match[2], oldId: match[3], newId: match[4], status: match[5], paths: [] };
      raw.push(change); pending = { value: change, remaining: /^[RC]/.test(change.status) ? 2 : 1 }; return;
    }
    const stat = parseStat(Buffer.from(value, "latin1"));
    stats.push(stat); if (!stat.paths.length) pending = { value: stat, remaining: 2 };
  });
  await readGitStream([...LOG, "--format=%x00COMMIT %H%x00", "--no-notes", "--raw", "--numstat", "--no-abbrev", "-z", ...options.revisions, ...PATHS], { ...options, reader });
  finishCommit();
  if (metadataCommits !== commits.commits || identity.digest("hex") !== commits.identity) throw new Error("Change metadata disagrees with commit traversal");
  checkAttributes();
  return { files, changes, metadataBytes };
}

async function expectedCommits(options, isId) {
  const hash = createHash("sha256");
  let commits = 0;
  let merges = 0;
  const reader = recordReader(10, MAX_LINE_BYTES, (record) => {
    const [id, ...parents] = record.toString("ascii").trimEnd().split(" ");
    if (!isId.test(id) || parents.some((parent) => !isId.test(parent))) {
      throw new Error("Malformed Git commit traversal");
    }
    commits += 1;
    if (parents.length > 1) merges += 1;
    hash.update(id);
  });
  await readGitStream(["rev-list", "--topo-order", "--no-commit-header", "--format=%H %P", ...options.revisions, ...PATHS],
    { ...options, reader });
  return { commits, merges, identity: hash.digest("hex") };
}

// Medium format indents messages and notes. Diff hunks prefix file content
// with a space, plus or minus. Neither can masquerade as an unindented header.
function quotePath(bytes, quoteHigh) {
  let value = "", quoted = false;
  const escapes = { 7: "a", 8: "b", 9: "t", 10: "n", 11: "v", 12: "f", 13: "r", 34: '"', 92: "\\" };
  for (const byte of bytes) {
    if (escapes[byte]) { value += "\\" + escapes[byte]; quoted = true; }
    else if (byte < 32 || byte === 127 || (quoteHigh && byte >= 128)) { value += "\\" + byte.toString(8).padStart(3, "0"); quoted = true; }
    else value += String.fromCharCode(byte);
  }
  return quoted ? '"' + value + '"' : value;
}
function pathRepresentations(prefix, bytes) {
  const full = Buffer.concat([Buffer.from(prefix), bytes]);
  return [quotePath(full, true), quotePath(full, false)];
}

export function patchReader(isId, coverage, findings, contract) {
  const hash = createHash("sha256");
  const outputHash = createHash("sha256");
  let files = 0;
  let phase = "commit";
  let oldLines = 0;
  let newLines = 0;
  let commitId = "", file = null, markerAllowed = false;

  function finishFile() {
    if (!file) return;
    const e = file.expected;
    if (e.oldId !== e.newId && !file.index) throw new Error("Git patch omitted expected object identities");
    if (e.status === "A" && !file.newMode || e.status === "D" && !file.deletedMode
        || !["A", "D"].includes(e.status) && e.oldMode !== e.newMode && (!file.oldMode || !file.newMode)) throw new Error("Git patch omitted expected mode metadata");
    if (/^[RC]/.test(e.status) && (!file.from || !file.to || !file.similarity)) throw new Error("Git patch omitted expected rename/copy metadata");
    if (e.binary) {
      if (file.hunks || (e.oldId !== e.newId && file.binary !== 1)) throw new Error("Git binary representation disagrees with numstat");
    } else if (file.binary || file.additions !== e.additions || file.deletions !== e.deletions
        || ((e.additions || e.deletions) && !file.hunks)) {
      throw new Error("Git text patch is incomplete or disagrees with independent numstat");
    }
    file = null;
  }
  function startFile(line) {
    finishFile();
    if (contract) {
      const e = contract.changes[files];
      if (!e || e.commit !== commitId) throw new Error("Git patch file/commit selection disagrees with metadata");
      const old = e.paths[0], next = e.paths[1] ?? old;
      const expected = [true, false].map(q => `diff --git ${quotePath(Buffer.concat([Buffer.from("a/"), old]), q)} ${quotePath(Buffer.concat([Buffer.from("b/"), next]), q)}`);
      if (!expected.includes(line)) throw new Error("Git patch path identities disagree with raw metadata");
      file = { expected: e, additions: 0, deletions: 0, hunks: 0, binary: 0, oldEnd: 0, newEnd: 0 };
    }
    files++;
  }
  function extendedHeader(line) {
    if (!file) return;
    const e = file.expected, old = e.paths[0], next = e.paths[1] ?? old;
    const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: ([0-7]{6}))?$/.exec(line);
    if (line.startsWith("index ") && !index) throw new Error("Malformed Git index header");
    if (index) {
      if (file.index || index[1] !== e.oldId || index[2] !== e.newId || index[3] && (index[3] !== e.oldMode || index[3] !== e.newMode)) throw new Error("Git patch index disagrees with raw object identities");
      file.index = true;
    } else if (line.startsWith("--- ")) {
      if (file.oldHeader || !(e.status === "A" ? ["/dev/null"] : pathRepresentations("a/", old)).includes(line.slice(4).replace(/\t$/, ""))) throw new Error("Invalid old-file patch header");
      file.oldHeader = true;
    } else if (line.startsWith("+++ ")) {
      if (file.newHeader || !file.oldHeader || !(e.status === "D" ? ["/dev/null"] : pathRepresentations("b/", next)).includes(line.slice(4).replace(/\t$/, ""))) throw new Error("Invalid new-file patch header");
      file.newHeader = true;
    } else if (/^(?:old|new|new file|deleted file) mode /.test(line)) {
      const m = /^(old|new|new file|deleted file) mode ([0-7]{6})$/.exec(line);
      if (!m || m[2] !== (/^(old|deleted)/.test(m[1]) ? e.oldMode : e.newMode)) throw new Error("Git patch mode disagrees with raw metadata");
      const key = m[1] === "deleted file" ? "deletedMode" : m[1] === "old" ? "oldMode" : "newMode";
      if (file[key]) throw new Error("Duplicate Git mode header"); file[key] = true;
    } else if (/^(rename|copy) (from|to) /.test(line)) {
      const m = /^(rename|copy) (from|to) (.*)$/.exec(line), kind = e.status[0] === "R" ? "rename" : e.status[0] === "C" ? "copy" : "";
      if (m[1] !== kind || file[m[2]] || !pathRepresentations("", m[2] === "from" ? old : next).includes(m[3])) throw new Error("Git rename/copy path disagrees with raw metadata");
      file[m[2]] = true;
    } else if (line.startsWith("similarity index ")) {
      if (!/^[RC]\d+$/.test(e.status) || line !== `similarity index ${Number(e.status.slice(1))}%`) throw new Error("Git similarity score disagrees"); file.similarity = true;
    } else if (line.startsWith("dissimilarity index ") && !/^M\d+$/.test(e.status)) throw new Error("Unexpected Git dissimilarity header");
  }

  function examine(record) {
    // The rules use ASCII only. Latin-1 preserves every byte and has the same
    // matching boundaries as UTF-8 replacement decoding, including bad bytes.
    const line = record.toString("latin1");
    if (line === "\\ No newline at end of file") {
      if (!markerAllowed) throw new Error("Invalid Git no-newline marker");
      markerAllowed = false; return matchRules(line);
    }
    markerAllowed = false;
    if (oldLines || newLines) {
      const prefix = line[0];
      if (prefix === "+" || prefix === " ") newLines -= 1;
      if (prefix === "-" || prefix === " ") oldLines -= 1;
      if (!["+", "-", " "].includes(prefix) || oldLines < 0 || newLines < 0) {
        throw new Error("Malformed or incomplete Git patch hunk");
      }
      if (file) { if (prefix === "+") file.additions++; if (prefix === "-") file.deletions++; }
      markerAllowed = true;
    } else if (line.startsWith("commit ") && isId.test(line.slice(7)) && !["author", "date"].includes(phase)) {
      finishFile(); commitId = line.slice(7);
      coverage.commitsExamined += 1;
      hash.update(line.slice(7));
      phase = "author";
    } else if (phase === "author" && /^Merge: [0-9a-f]{4,64}(?: [0-9a-f]{4,64})+$/.test(line)) {
      // Merge identity is counted from the independently validated parent list.
    } else if (phase === "author" && line.startsWith("Author: ")) {
      phase = "date";
    } else if (phase === "date" && line.startsWith("Date: ")) {
      phase = "message";
    } else if (["message", "patch"].includes(phase) && line.startsWith("diff --git ")) {
      phase = "patch";
      startFile(line);
    } else if (phase === "message" && (line === "" || line.startsWith("    ") || /^Notes(?: \(.+\))?:$/.test(line))) {
      // Git metadata is included in rule matching.
    } else if (phase === "patch") {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line);
      if (hunk) {
        const oldStart = Number(hunk[1]), newStart = Number(hunk[3]);
        oldLines = Number(hunk[2] ?? 1); newLines = Number(hunk[4] ?? 1);
        if (![oldStart, newStart, oldLines, newLines, oldStart + oldLines, newStart + newLines].every(Number.isSafeInteger)
            || !oldLines && !newLines || oldLines && !oldStart || newLines && !newStart) throw new Error("Malformed Git hunk range");
        if (file) {
          if (!file.oldHeader || !file.newHeader || oldStart < file.oldEnd || newStart < file.newEnd) throw new Error("Incomplete or overlapping Git hunk headers");
          file.hunks++; file.oldEnd = oldStart + oldLines; file.newEnd = newStart + newLines;
        }
      } else if (/^Binary files .+ and .+ differ$/.test(line)) {
        coverage.binaryPlaceholders += 1;
        if (file) {
          const e = file.expected, old = e.paths[0], next = e.paths[1] ?? old;
          const expected = [true, false].map(q => `Binary files ${e.status === "A" ? "/dev/null" : quotePath(Buffer.concat([Buffer.from("a/"), old]), q)} and ${e.status === "D" ? "/dev/null" : quotePath(Buffer.concat([Buffer.from("b/"), next]), q)} differ`);
          if (!expected.includes(line)) throw new Error("Git binary path identity disagrees"); file.binary++;
        }
      } else if (line !== "" && line !== "\\ No newline at end of file"
          && !/^(?:index |--- |\+\+\+ |(?:old|new|deleted file|new file) mode |(?:dis)?similarity index |(?:rename|copy) (?:from|to) )/.test(line)) {
        throw new Error("Unexpected Git patch record");
      } else extendedHeader(line);
    } else {
      throw new Error("Unexpected Git commit record");
    }
    matchRules(line);
  }

  function matchRules(line) {
    for (const [index, pattern] of HISTORY_SECRET_PATTERNS.entries()) {
      if (!findings.has(index) && pattern.test(line)) findings.add(index);
    }
  }

  const reader = recordReader(10, MAX_LINE_BYTES, (record) => {
    examine(record);
    coverage.linesExamined += 1;
    coverage.bytesExamined += record.length + 1;
  });
  return {
    write(chunk) {
      coverage.bytesReceived += chunk.length;
      outputHash.update(chunk);
      reader.write(chunk);
    },
    clear: reader.clear,
    end() {
      reader.end();
      if (oldLines || newLines || ["author", "date"].includes(phase)) {
        throw new Error("Git output ended inside a commit or patch hunk");
      }
      finishFile();
    },
    verify(commits, expectedFiles) {
      if (coverage.commitsExamined !== commits.commits || hash.digest("hex") !== commits.identity) {
        throw new Error("Git patch stream disagrees with independent commit traversal");
      }
      if (files !== (typeof expectedFiles === "number" ? expectedFiles : expectedFiles.files)) throw new Error("Git patch stream disagrees with independent file traversal");
      return outputHash.digest("hex");
    },
  };
}

function emptyCoverage() {
  return {
    bytesReceived: 0, bytesExamined: 0, linesExamined: 0, commitsExamined: 0,
    mergeCommitsTraversed: 0, binaryPlaceholders: 0, reachableBlobsExamined: 0,
  };
}

export async function scanGitHistory({ cwd, env = process.env } = {}) {
  const coverage = emptyCoverage();
  const findings = new Set();
  const options = { cwd, env: { ...env, LC_ALL: "C", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" } };
  let failure = null;
  try {
    const { isId, idLength } = checkRepository(options);
    const selected = selection(options, isId);
    options.revisions = selected.revisions; options.idLength = idLength;
    const commits = options.revisions.length ? await expectedCommits(options, isId)
      : { commits: 0, merges: 0, identity: createHash("sha256").digest("hex") };
    const contract = options.revisions.length ? await expectedPatches(options, isId, commits) : { files: 0, changes: [], metadataBytes: 0 };
    coverage.expectedPatchSections = contract.files;
    coverage.changeMetadataBytes = contract.metadataBytes;
    coverage.selectionIdentity = selected.identity;
    if (options.revisions.length) {
      const reader = patchReader(isId, coverage, findings, contract);
      await readGitStream(patchLog(options), { ...options, reader });
      const identity = reader.verify(commits, contract);

      // Agreement is only a consistency check; completeness is established by
      // reconciling each section with the separate raw/numstat contract above.
      const confirmation = createHash("sha256");
      await readGitStream(patchLog(options), { ...options, reader: {
        write: (chunk) => confirmation.update(chunk),
        end() {},
        clear() {},
      } });
      if (confirmation.digest("hex") !== identity) {
        throw new Error("Git patch output differed between independent reads");
      }
    }
    if (selection(options, isId).identity !== selected.identity) throw new Error("Git ref/object selection changed during scanning");
    coverage.mergeCommitsTraversed = commits.merges;
  } catch (error) {
    failure = error instanceof Error ? error.message : "Unknown Git history scan error";
  }
  return { ok: failure === null, failure, findings: [...findings].sort(), ...coverage };
}
