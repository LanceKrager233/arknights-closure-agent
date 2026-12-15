import {randomUUID} from "node:crypto";
import {gachaRole,gachaRecords,mergeGacha,clearGacha} from "./player-store.mjs";
import {parseHeybox} from "./heybox-import.mjs";
import {analyzeGacha,describeGacha} from "./gacha-analysis.mjs";
import {downloadHeybox} from "./heybox-download.mjs";

// Previewing a signed URL must not require a second download on confirmation.
// Keep only validated rows, never the URL or the original file.
const previews=new Map();
export function discardGachaPreview(role){
  const item=previews.get(role);
  if(item)clearTimeout(item.timer);
  previews.delete(role);
}
export async function gachaAction({action,role,input,url,token}){
  const profile=gachaRole(role);
  if(action==="records")return gachaRecords(role);
  if(action==="clear"){
    discardGachaPreview(role);
    return {removed:clearGacha(role)};
  }
  if(action==="preview"){
    if(url!=null&&input!=null)throw Error("请只提交一种导入来源。");
    const parsed=parseHeybox(url==null?input:await downloadHeybox(url));
    const summary=mergeGacha(role,parsed);
    const rows=parsed.records;
    discardGachaPreview(role);
    if(summary.added){
      if(previews.size>=4)discardGachaPreview(previews.keys().next().value);
      summary.token=randomUUID();
      const timer=setTimeout(()=>discardGachaPreview(role),5*60_000);
      timer.unref();
      previews.set(role,{token:summary.token,parsed,timer});
    }
    return {...summary,uid:profile.uid,firstTs:rows[0].ts,lastTs:rows.at(-1).ts,
      six:rows.filter(row=>row.rarity===6).length,pools:new Set(rows.map(row=>row.pool)).size};
  }
  if(action==="commit"){
    const pending=previews.get(role);
    if(!pending||pending.token!==token)throw Error("导入预览已失效，请重新预览。");
    discardGachaPreview(role);
    return mergeGacha(role,pending.parsed,true);
  }
  throw Error("未知抽卡操作。");
}

export function gachaReply(message,role){
  const q=message.replace(/\s/g,"");
  const source="本机抽卡分析";
  const open={source,action:"gacha"};
  if(/https?:\/\//i.test(q))return {...open,text:"请在导入框中粘贴小黑盒导出直链。不要在聊天中分享私人链接。"};
  if(!/(?:小黑盒|(?:抽卡|寻访)(?:记录|分析|统计|历史|情况|数据|明细)|(?:历史|分析|统计|导入)(?:我的)?(?:抽卡|寻访)|(?:六星|6星)(?:率|排行|时间线|间隔)|出货率|最近.{0,8}(?:六星|6星)|(?:几抽|多少抽)(?:出|一)(?:个)?(?:六星|6星)|(?:抽了|出了|抽到).{0,8}(?:六星|6星|多少抽|几抽|多少发|多少次|几次))/.test(q))return null;
  if(/导入|上传|粘贴|同步/.test(q)||q==="小黑盒")return {...open,text:"请在抽卡分析里选择角色，用小黑盒导出链接或 JSON 文件预览后导入。"};
  if(!role)return {...open,text:"请先选择明日方舟角色，再查看本机抽卡记录。"};
  const records=gachaRecords(role);
  if(!records.length)return {...open,text:"当前角色还没有抽卡记录。可以导入小黑盒导出的明日方舟 JSON。"};
  const requested=q.match(/[「“](.+?)[」”](?:池|卡池)?的?(?:六星率|抽卡记录|抽卡分析)/)?.[1]||
    q.match(/中坚寻访|常驻标准寻访|标准寻访|中坚甄选|联合行动/)?.[0];
  const pool=[...new Set(records.map(r=>r.pool))].filter(p=>q.includes(p)).sort((a,b)=>b.length-a.length)[0];
  if(requested&&!pool)return {source,action:"gacha_details",text:"当前角色没有「"+requested+"」的记录，请查看已导入的卡池名称。"};
  const stats=analyzeGacha(pool?records.filter(r=>r.pool===pool):records);
  const recent=stats.sixList.slice(0,5).map(r=>r.name+"（"+r.pool+"）");
  const ranking=/排行|最多/.test(q);
  const detail=ranking?"六星排行："+stats.top.map(r=>r.name+" × "+r.count).join("、"):"最近六星："+recent.join("、");
  const text=(pool?"「"+pool+"」\n":"")+describeGacha(stats)+(recent.length?"\n"+detail:"");
  return {source,text,tools:["gacha_analysis"],action:"gacha_details"};
}
