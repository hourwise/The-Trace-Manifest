import assert from "node:assert/strict";
import test from "node:test";
import { restoreWorkerAProductionPreset } from "../editorial-pipeline/stage2-glimmer-runner.ts";

function fakeV3(statuses: string[]) {
  let loads = 0;
  const fetchImpl = (async (url: string | URL | Request) => {
    if (String(url).endsWith("/api/production/restore")) return Response.json({ ok: true, job_id: `job-${++loads}` });
    const status = statuses[loads - 1];
    return Response.json({ ok: true, job: { status, error: status === "failed" ? "cannot bind 127.0.0.1:8000" : null } });
  }) as typeof fetch;
  return { fetchImpl, loads: () => loads };
}
const quick = { retryDelayMs: 0, pollMs: 1, loadTimeoutMs: 3 };

test("a failed load is retried until the model is ready", async () => {
  const v3 = fakeV3(["failed", "ready"]);
  assert.equal(await restoreWorkerAProductionPreset({ fetchImpl: v3.fetchImpl, ...quick }), true);
  assert.equal(v3.loads(), 2);
});

test("repeated failure is reported, not hidden", async () => {
  const v3 = fakeV3(["failed", "failed", "failed"]);
  assert.equal(await restoreWorkerAProductionPreset({ fetchImpl: v3.fetchImpl, ...quick }), false);
  assert.equal(v3.loads(), 3);
});

test("a load still in progress is never doubled", async () => {
  const v3 = fakeV3(["loading"]);
  assert.equal(await restoreWorkerAProductionPreset({ fetchImpl: v3.fetchImpl, ...quick }), false);
  assert.equal(v3.loads(), 1);
});

test("a retry never displaces another job that took the card", async () => {
  const v3 = fakeV3(["failed", "ready"]);
  assert.equal(await restoreWorkerAProductionPreset({ fetchImpl: v3.fetchImpl, ...quick, mayRetry: () => false }), false);
  assert.equal(v3.loads(), 1);
});
