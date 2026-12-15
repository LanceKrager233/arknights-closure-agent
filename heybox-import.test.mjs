import test from "node:test";
import assert from "node:assert/strict";
import {parseHeybox} from "./heybox-import.mjs";

function sample(c, uid = "012345678") {
  return {info:{uid}, data:{"1712345678":{p:"标准寻访", c}}};
}

test("Heybox preserves duplicate pulls, ten-pull positions and unknown names in time order", () => {
  const entries = Array.from({length:10}, () => ["芬", 2, 0]);
  entries[0] = ["麒麟X夜刀", 5, 1];
  const input = sample(entries);
  input.data["1712345600"] = {p:"新寻访", c:[["未来干员", 4, false]]};
  const before = structuredClone(input);
  const {uid,records} = parseHeybox(input);
  assert.equal(uid, "012345678");
  assert.equal(records.length, 11);
  assert.deepEqual(records[0], {ts:1712345600,pos:0,pool:"新寻访",name:"未来干员",rarity:5,isNew:false});
  assert.deepEqual(records[1], {ts:1712345678,pos:0,pool:"标准寻访",name:"麒麟R夜刀",rarity:6,isNew:true});
  assert.deepEqual(records.slice(1).map(r => r.pos), [0,1,2,3,4,5,6,7,8,9]);
  assert.ok(records.slice(2).every(r => r.name === "芬" && r.rarity === 3 && !r.isNew));
  assert.deepEqual(input, before);
});

test("star counts use one encoding per file, accepting displayed stars and unambiguous endpoints", () => {
  const {uid,records} = parseHeybox(sample([["阿米娅","5","0"],[" 能天使 ",6,true]], 1234567));
  assert.equal(uid, "1234567");
  assert.deepEqual(records.map(r => [r.name,r.rarity,r.isNew]), [["阿米娅",5,false],["能天使",6,true]]);
  assert.equal(parseHeybox(sample([["新干员",0,"1"]])).records[0].rarity, 1);
  assert.equal(parseHeybox(sample([["新干员",6,false]])).records[0].rarity, 6);
  assert.throws(() => parseHeybox(sample([["新干员",5,0]])), /无法判断星级编码/);
  assert.throws(() => parseHeybox(sample([["阿米娅",5,0],["芬",2,1]])), /星级编码.*冲突/);
  assert.throws(() => parseHeybox(sample([["能天使",2,1]])), /图鉴不符/);
});

test("malformed batches abort the whole import with a reason, never partial records", () => {
  const valid = [["能天使",5,0]];
  for (const uid of [0, "", "0000", "test", 1.2, Number.MAX_SAFE_INTEGER+1, null])
    assert.throws(() => parseHeybox(sample(valid, uid)), /UID/);
  assert.throws(() => parseHeybox(null), /UID/);
  for (const data of [null, [], {}, {"1712345678000":{p:"标准",c:valid}}, {"1712345678":null}])
    assert.throws(() => parseHeybox({...sample(valid),data}), /记录|时间|卡池/);
  assert.throws(() => parseHeybox(sample([])), /缺少干员/);
  for (const row of [null, ["芬",2], ["",3,1], ["芬",true,0], ["芬",1.5,0], ["芬",7,0], ["芬",2,"false"]])
    assert.throws(() => parseHeybox(sample([...valid, row])), /第 2 抽/);
  const oversized = sample(new Array(100001).fill(valid[0]));
  assert.throws(() => parseHeybox(oversized), /100000/);
});
