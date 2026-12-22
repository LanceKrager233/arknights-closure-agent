async function readInputs(){
  if(location.origin!=="https://riic.autos")return null;
  const state=JSON.parse(localStorage.getItem("arknights-infra-calc-session-v5")||"null");
  if(!state)return null;
  const settings=JSON.parse(localStorage.getItem("riic-web-user-settings")||"{}");
  const {boxSource,operbox,layout,rotationProfile,sourceName,fiammettaEnabled,presetLabel,layoutSource,expiresAt}=state;
  return {boxSource,operbox,layout,rotationProfile,sourceName,fiammettaEnabled,presetLabel,layoutSource,expiresAt,
    strict:settings.strictMaaOperatorOrder??true,sort:settings.allowReplacementOperatorSort??false};
}
async function requestApi(route,payload){
  if(location.origin!=="https://riic.autos")throw Error("网站连接失效。");
  const response=await fetch("/api/"+route,{
    method:payload?"POST":"GET",credentials:"same-origin",redirect:"error",cache:"no-store",
    headers:{"Content-Type":"application/json","X-RIIC-Client-Schema":"2"},
    body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(90000)
  });
  const reply=await response.json();
  if(!response.ok||!reply.success)return {error:reply.error?.message||reply.message||"RIIC 请求失败，HTTP "+response.status};
  return {data:reply.data};
}
function exportPayload(schedule,input){
  if(!schedule?.shifts?.length||schedule.execution_complete===false)throw Error("求解结果不完整，已停止导出。");
  const shifts=schedule.shifts.map(shift=>{
    const events=shift.events||{};
    return {name:shift.name,periods:shift.periods?.length?shift.periods:undefined,duration_hours:shift.duration_hours,
      drone_target_room_id:events.drone_target_room_id??null,fiammetta_target:events.fiammetta_target??null,
      empty_recycle:events.empty_recycle,training_assist:events.training_assist??undefined,maa_groups:shift.maa_groups??undefined,
      rooms:shift.rooms.map(room=>{
        const {room_id,facility,level,slots,autofill,autofill_slots,candidates,skip,use_groups,maa_group_name,product}=room;
        return {room_id,facility,level,slots,autofill,autofill_slots:autofill_slots?.length?autofill_slots:undefined,
          candidates:candidates?.length?candidates:undefined,skip,use_groups,maa_group_name,product,
          manual_skill_efficiency_pct:room.efficiency?.used_manual_skill_override??undefined};
      })};
  });
  return {contract_version:2,target_format:"maa",source_kind:"calculator",layout:input.layout,shifts,
    rotation_mode:schedule.rotation_mode,execution_complete:schedule.execution_complete,profile_key:schedule.profile_key||undefined,
    preserve_fresh_candidates:true,schedule_mode:schedule.schedule_mode||undefined,start_time:schedule.start_time?.trim()||"08:00",
    fiammetta_enabled:schedule.shifts.some(s=>s.events?.fiammetta_applied||s.events?.fiammetta_target),
    dorm_locks:schedule.dorm_locks?.length?schedule.dorm_locks:undefined,
    options:{strict_operator_order:input.strict,allow_replacement_sort:input.sort}};
}
async function solve(input,api){
  const health=await api("health");
  if(!health.plannerReady)throw Error("RIIC 求解器暂不可用。");
  const {layout,operbox,sourceName,boxSource,rotationProfile:rotation,fiammettaEnabled}=input;
  const payload={layout,sourceName,boxSource,rotation,fiammetta_enable:fiammettaEnabled};
  if(boxSource!=="sample")payload.operbox=operbox;
  let result;
  if(health.taskQueue?.enabled&&boxSource!=="sample"){
    if(health.taskQueue.ready===false)throw Error("排班队列暂不可用。");
    let task=await api("tasks",payload);
    const taskId=task.taskId;
    const deadline=Date.now()+180000;
    while(["pending","running","buffered"].includes(task.status)){
      if(!taskId||Date.now()>deadline)throw Error("排班等待超时，请检查网站任务记录。");
      await new Promise(resolve=>setTimeout(resolve,1600));
      task=await api("tasks/"+encodeURIComponent(taskId));
    }
    if(task.status!=="done")throw Error(task.error||"网站排班未完成。");
    result=task.result;
  }else result=await api("plan",payload);
  const exported=await api("schedule/export",exportPayload(result?.schedule,input));
  if(!exported.maa_document?.plans?.length)throw Error("网站未返回 MAA 班表。");
  return exported.maa_document;
}
module.exports={readInputs,requestApi,solve};
