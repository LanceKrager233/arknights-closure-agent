import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("desktop child announces its own listening port and exits on disconnect", {timeout: 25000}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "closure-desktop-"));
  const child = fork(new URL("./desk.mjs", import.meta.url), [], {
    windowsHide: true, silent: true,
    env: { ...process.env, RIIC_BUTLER_DATA_DIR: dir, RIIC_DESKTOP_CHILD: "1", RIIC_BUTLER_PORT: "0" }
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
    await rm(dir, {recursive:true, force:true, maxRetries:3});
  });
  const [message] = await Promise.race([once(child, "message"), exited]);
  assert.equal(message?.type, "ready");
  const {origin} = message;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
  const ask = body => fetch(origin + "/chat", {
    method:"POST", headers:{origin,"content-type":"application/json"}, body:JSON.stringify(body)
  });
  const result = await ask({mode:"local",message:"查阿米娅的基建技能"});
  assert.equal(result.status, 200);
  assert.match((await result.json()).text, /小提琴独奏/);
  assert.equal((await ask({})).status, 400);
  child.disconnect();
  assert.equal((await exited)[0], 0);
});
