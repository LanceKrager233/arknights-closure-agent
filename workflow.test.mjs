import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("resume a suspended goal in a fresh process using only its run ID", async () => {
  const dir = await mkdtemp(join(tmpdir(), "riic-butler-"));
  try {
    const run = (mode, ...args) => JSON.parse(execFileSync(process.execPath,
      [fileURLToPath(new URL("./workflow.mjs", import.meta.url)), mode, "file:state.db", ...args],
      { cwd: dir, encoding: "utf8", timeout: 30000 }).trim().split("\n").at(-1));
    const first = run("start");
    assert.equal(first.status, "suspended");
    const second = run("resume", first.runId);
    assert.equal(second.status, "success");
    assert.equal(second.runId, first.runId);
    assert.deepEqual(second.result, { goal: "先平铺精二" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
