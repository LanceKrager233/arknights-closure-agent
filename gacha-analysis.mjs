function counts(){
  return {total:0,six:0,five:0,newCount:0,firstTs:null,lastTs:null};
}

function addPull(group,{ts,rarity,isNew}){
  group.total++;
  if(rarity===6)group.six++;
  if(rarity===5)group.five++;
  if(isNew)group.newCount++;
  group.firstTs??=ts;
  group.lastTs=ts;
}

function summarize(group){
  return {
    ...group,
    sixRate:group.total?group.six/group.total*100:0,
    average:group.six?group.total/group.six:null,
  };
}

// Expects validated, deduplicated pulls. pos preserves the order within a ten-pull.
// Pool names are labels from the export, not identifiers of pity counters.
export function analyzeGacha(records){
  const overall=counts(),stars={1:0,2:0,3:0,4:0,5:0,6:0};
  const groups=new Map(),frequencies=new Map(),sixList=[];
  const ordered=records.toSorted((a,b)=>a.ts-b.ts||a.pos-b.pos);
  for(const pull of ordered){
    const {ts,pos,pool,name,rarity,isNew}=pull;
    const group=groups.get(pool)??{pool,...counts(),sinceSix:null};
    // Reinsertion orders groups by their last pull, including ties on ts.
    groups.delete(pool);
    groups.set(pool,group);
    addPull(overall,pull);
    addPull(group,pull);
    stars[rarity]++;
    if(group.sinceSix!==null)group.sinceSix++;
    if(rarity===6){
      sixList.push({ts,pos,pool,name,isNew,gap:group.sinceSix});
      group.sinceSix=0;
      frequencies.set(name,(frequencies.get(name)??0)+1);
    }
  }
  const top=Array.from(frequencies,([name,count])=>({name,count}))
    .sort((a,b)=>b.count-a.count).slice(0,10);
  return {
    ...summarize(overall),stars,
    pools:Array.from(groups.values(),summarize).reverse(),
    sixList:sixList.reverse(),top,
  };
}

const day=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai"});
export function describeGacha(stats){
  if(!stats.total)return "当前角色还没有抽卡记录。请先导入小黑盒的明日方舟抽卡记录。";
  const {total,six,five,newCount,sixRate,average,firstTs,lastTs,pools,sixList}=stats;
  const start=day.format(firstTs*1000),end=day.format(lastTs*1000);
  const lines=[
    "已导入 "+(start===end?start:start+" 至 "+end)+" 的记录，共 "+total+" 抽，涉及 "+pools.length+" 个卡池名称。",
    "六星 "+six+" 次（"+sixRate.toFixed(2)+"%），五星 "+five+" 次，首次获得 "+newCount+" 次。",
  ];
  if(six){
    const last=sixList[0];
    lines.push("按总抽数折算，平均 "+average.toFixed(2)+" 抽一个六星。");
    lines.push("最近一次六星是「"+last.pool+"」的"+last.name+"，此后该池又抽了 "+pools.find(p=>p.pool===last.pool).sinceSix+" 次。");
  }
  lines.push("只统计已导入的记录，同名卡池合并，不推算保底。");
  return lines.join("\n");
}
