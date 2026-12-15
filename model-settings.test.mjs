import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearModelSettings, publicModelSettings, readModelSettings, saveModelSettings } from "./model-settings.mjs";

test("changing models reuses ciphertext only within the same provider and endpoint",async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"closure-settings-")),file=path.join(dir,"settings.json");
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const initial={model:"provider/one",baseURL:"https://example.org/v1",apiKey:"dummy"};
  await saveModelSettings(initial,file,async()=>"protected");
  const next={...initial,model:"provider/two",apiKey:""};
  await saveModelSettings(next,file,()=>assert.fail("should reuse the encrypted key"));
  for(const change of [{model:"other/two"},{baseURL:"https://other.example/v1"},{baseURL:""}]){
    await assert.rejects(saveModelSettings({...next,...change},file),/重新填写/);
  }
  assert.equal((await publicModelSettings(file)).model,next.model);
  assert.equal(JSON.parse(await readFile(file)).protectedKey,"protected");
});

test("model settings persist an encrypted key without exposing it publicly", async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"riic-model-")), file=path.join(dir,"model.json");
  const protect=async value=>Buffer.from("encrypted:"+value).toString("base64");
  const unprotect=async value=>Buffer.from(value,"base64").toString().slice("encrypted:".length);
  try {
    await saveModelSettings({model:"deepseek/deepseek-chat",baseURL:"https://api.deepseek.com/v1",apiKey:"test-secret"},file,protect);
    assert.doesNotMatch(await readFile(file,"utf8"),/test-secret/);
    assert.deepEqual(await readModelSettings(file,unprotect),{model:"deepseek/deepseek-chat",baseURL:"https://api.deepseek.com/v1",apiKey:"test-secret"});
    assert.deepEqual(await publicModelSettings(file),{model:"deepseek/deepseek-chat",baseURL:"https://api.deepseek.com/v1",configured:true});
    await clearModelSettings(file); assert.deepEqual(await publicModelSettings(file),{configured:false});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
