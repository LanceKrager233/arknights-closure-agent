const {createHash,randomUUID}=require("node:crypto");
const facilities={control:"Control",manufacture:"Mfg",trading:"Trade",power:"Power",meeting:"Reception",hire:"Office",recycle:"Recycle",processing:"Processing",training:"Training",dormitory:"Dorm"};
function shiftOptions(document,index){
  if(!Number.isInteger(index)||index<0||!Array.isArray(document?.plans)||document.plans.length>24)throw Error("班次无效。");
  const rooms=document.plans[index]?.rooms;
  if(!rooms||typeof rooms!=="object"||Array.isArray(rooms))throw Error("网站作业缺少房间配置。");
  const facility=[];
  let assigned=0;
  for(const [key,list] of Object.entries(rooms)){
    if(!Object.hasOwn(facilities,key)||!Array.isArray(list)||list.length>12)throw Error("不支持的房间配置。");
    for(const room of list){
      if(!room||typeof room!=="object"||Array.isArray(room))throw Error("房间格式错误。");
      if(room.operators!==undefined&&(!Array.isArray(room.operators)||!room.operators.every(n=>typeof n==="string"&&n.trim())))throw Error("干员名单格式错误。");
      if(!room.skip)assigned+=room.operators?.length||0;
    }
    if(list.some(room=>!room.skip))facility.push(facilities[key]);
  }
  if(!assigned)throw Error("班次没有可执行的干员安排。");
  return {facility,mode:10000,plan_index:index};
}
function digest(value){return createHash("sha256").update(JSON.stringify(value)).digest("hex")}
const {readInputs,requestApi,solve}=require("./riic-solver.cjs");
function scheduleController(web,submit){
  const pending=new Map();
  async function evaluate(fn,...args){
    if(new URL(web.getURL()).origin!=="https://riic.autos")throw Error("请等待 RIIC 网站加载完成。");
    return web.executeJavaScript("("+fn.toString()+")(..."+JSON.stringify(args)+")");
  }
  async function api(route,payload){
    const result=await evaluate(requestApi,route,payload);
    if(result.error)throw Error(result.error);
    return result.data;
  }
  async function inspect(){
    const state=await evaluate(readInputs);
    if(!["maa","skland"].includes(state?.boxSource)||!Array.isArray(state.operbox)||!state.operbox.length)
      throw Error("请先登录 RIIC，使用森空岛同步干员和布局，或在基建计算器导入自己的干员并核对布局。");
    if(!state.layout?.rooms?.length||!state.rotationProfile||!(Date.parse(state.expiresAt)>Date.now()))
      throw Error("布局、轮换配置缺失或数据过期，请先在网站同步。");
    const {expiresAt,...input}=state;
    return {input,count:input.operbox.length,layout:input.presetLabel||input.layout.template,layoutSource:input.layoutSource,fingerprint:digest(input)};
  }
  return async function schedule({action,thread,role,token,shift}){
    for(const [key,value] of pending)if(value.expires<=Date.now())pending.delete(key);
    if(!thread||typeof thread!=="string")throw Error("会话无效。");
    if(action==="schedule"){
      pending.delete(thread);
      const info=await inspect();
      const doc=await solve(info.input,api);
      const current=await inspect();
      if(current.fingerprint!==info.fingerprint)throw Error("计算期间干员或布局已变化，请重新排班。");
      doc.plans.forEach((_,i)=>shiftOptions(doc,i));
      const id=randomUUID();
      pending.set(thread,{role,id,doc,checksum:digest(doc),fingerprint:current.fingerprint,expires:Date.now()+600000});
      const lines=doc.plans.map((plan,i)=>{
        const rooms=Object.values(plan.rooms).flat().filter(r=>!r.skip);
        return "第"+(i+1)+"班 · "+rooms.length+" 间 · 中枢 "+(plan.rooms.control?.[0]?.operators?.join("、")||"按作业设置")+(plan.drones?.enable?" · 使用无人机 "+plan.drones.rule:"");
      });
      const labels={control:"中枢",manufacture:"制造站",trading:"贸易站",power:"发电站",meeting:"会客室",hire:"办公室",recycle:"回收站",processing:"加工站",training:"训练室",dormitory:"宿舍"};
      const details=doc.plans.map(plan=>Object.entries(plan.rooms).flatMap(([key,list])=>list.map((room,index)=>{
        const assignment=room.skip?"跳过":room.operators?.join("、")|| (room.autofill?"自动填充":"按作业设置");
        return labels[key]+(list.length>1?index+1:"")+" · "+assignment;
      })).join("\n"));
      return {token:id,details,total:doc.plans.length,text:"博士，已按网站的 "+info.count+" 名干员和"+(info.layoutSource==="skland"?"森空岛":"本地")+"布局 "+info.layout+" 在后台排好班啦！\n"+lines.join("\n")+"\n请核对班次和游戏账号。回复「确认换班」执行第 1 班，或「确认第2班」指定班次。10 分钟内有效，回复「取消」放弃。"};
    }
    const item=pending.get(thread);
    if(!item||item.id!==token||item.role!==role||Date.now()>=item.expires)throw Error("方案已失效或角色已切换，请重新排班。");
    if(action==="discard"){pending.delete(thread);return {text:"已取消本次换班。"}}
    if(action!=="dispatch")throw Error("指令无效。");
    shiftOptions(item.doc,shift);
    const info=await inspect();
    if(info.fingerprint!==item.fingerprint)throw Error("干员或布局有变化，请重新排班。");
    if(digest(item.doc)!==item.checksum)throw Error("班表已改变，请重新排班并确认。");
    if(pending.get(thread)!==item||Date.now()>=item.expires)throw Error("方案已过期。");
    pending.delete(thread);
    return submit({role,document:item.doc,index:shift});
  };
}
module.exports={scheduleController,shiftOptions};
