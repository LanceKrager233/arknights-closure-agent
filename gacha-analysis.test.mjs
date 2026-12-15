import assert from "node:assert/strict";
import test from "node:test";
import {analyzeGacha,describeGacha} from "./gacha-analysis.mjs";

const ts=1700000000;
function pull(pos,rarity,pool="标准寻访",name="干员"+rarity,offset=0,isNew=false){
  return {ts:ts+offset,pos,pool,name,rarity,isNew};
}

test("empty history and a pool without six-stars have no invented intervals",()=>{
  const blank=analyzeGacha([]);
  assert.deepEqual(blank,{
    total:0,six:0,five:0,newCount:0,sixRate:0,average:null,firstTs:null,lastTs:null,
    stars:{1:0,2:0,3:0,4:0,5:0,6:0},pools:[],sixList:[],top:[],
  });
  assert.match(describeGacha(blank),/导入小黑盒/);
  const stats=analyzeGacha([pull(0,4),pull(1,5)]);
  assert.equal(stats.average,null);
  assert.equal(stats.pools[0].sinceSix,null);
  assert.equal(stats.pools[0].average,null);
  assert.doesNotMatch(describeGacha(stats),/平均|NaN|Infinity|null|最近一次/);
});

test("a shuffled ten-pull keeps equal and consecutive six-stars in batch order",()=>{
  const pulls=[3,6,6,4,5,6,3,4,3,5].map((rarity,i)=>
    Object.freeze(pull(i,rarity,"标准寻访","干员"+rarity,0,i===1||i===4)));
  const reversed=Object.freeze(pulls.reverse());
  const stats=analyzeGacha(reversed);
  assert.equal(reversed[0].pos,9);
  assert.deepEqual(stats.stars,{1:0,2:0,3:3,4:2,5:2,6:3});
  assert.deepEqual(stats.sixList.map(r=>[r.pos,r.gap,r.isNew]),[[5,3,false],[2,1,false],[1,null,true]]);
  assert.deepEqual(stats.top,[{name:"干员6",count:3}]);
  assert.deepEqual(stats.pools,[{
    pool:"标准寻访",total:10,six:3,five:2,newCount:2,sixRate:30,
    average:10/3,firstTs:ts,lastTs:ts,sinceSix:4,
  }]);
  assert.equal(stats.sixRate,30);
  assert.equal(stats.average,10/3);
  assert.match(describeGacha(stats),/30\.00%.*\n.*3\.33 抽/);
});

test("pool intervals ignore other pools, while totals and timestamps cover all records",()=>{
  const stats=analyzeGacha([
    pull(0,4,"乙池","丁",4),pull(0,6,"甲池","丙",3),pull(0,3,"乙池","戊",2),
    pull(0,6,"乙池","丙",1),pull(0,6,"甲池","己",0,true),
  ]);
  assert.equal(stats.firstTs,ts);
  assert.equal(stats.lastTs,ts+4);
  assert.equal(stats.total,5);
  assert.equal(stats.newCount,1);
  assert.deepEqual(stats.pools.map(p=>[p.pool,p.total,p.sinceSix]),[["乙池",3,2],["甲池",2,0]]);
  assert.deepEqual(stats.sixList.map(p=>[p.pool,p.gap]),[["甲池",1],["乙池",null],["甲池",null]]);
  assert.deepEqual(stats.top,[{name:"丙",count:2},{name:"己",count:1}]);
  assert.match(describeGacha(stats),/甲池.*丙.*0 次/);
});

test("top list is limited to ten and excludes all lower rarities",()=>{
  const records=Array.from({length:12},(_,i)=>pull(0,6,"甲池","六星"+i,i));
  records.push(pull(0,6,"乙池","六星11",15),pull(1,5,"乙池","五星",15));
  const {top}=analyzeGacha(records);
  assert.equal(top.length,10);
  assert.deepEqual(top[0],{name:"六星11",count:2});
  assert.ok(!top.some(r=>r.name==="五星"));
});
