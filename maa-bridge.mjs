import { randomUUID } from "node:crypto";

export const maaActions = {
  LinkStart:"一键长草", "LinkStart-WakeUp":"开始唤醒", "LinkStart-Recruiting":"自动公招",
  "LinkStart-Base":"基建换班", "LinkStart-Combat":"远程作战（单作战配置）", "LinkStart-Mall":"信用收支",
  "LinkStart-Mission":"领取奖励", "LinkStart-AutoRoguelike":"自动肉鸽",
  "Toolbox-Reclamation":"生息演算", "Toolbox-GachaOnce":"单次寻访", "Toolbox-GachaTenTimes":"十次寻访",
  CaptureImage:"排队截图", CaptureImageNow:"立即截图", HeartBeat:"查询当前任务", StopTask:"停止当前任务",
  "Settings-Stage1":"设置作战关卡", "Settings-ConnectAddress":"设置连接地址",
};

export function createMaaBridge(){
  const jobs = new Map();
  let device="",lastPoll=0, screenshot=null;
  const online=()=>Boolean(device)&&Date.now()-lastPoll<30000;
  function schedule(type,params,target){
    if(jobs.size>=80){
      const old=[...jobs.values()].find(j=>["SUCCESS","FAILED","已失效","结果未知"].includes(j.status));
      // A cancellation can reuse its own slot, never another active task's.
      if(!old&&!target)throw Error("任务队列已满");
      jobs.delete(old?.id??target);
    }
    const id=randomUUID();
    jobs.set(id,{id,type,params,target,status:"等待领取",note:""});
    return {id};
  }
  return {
    state(){
      return {actions:maaActions,online:online(),device,jobs:[...jobs.values()].map(({id,type,status,note})=>({id,type,status,note})).reverse(),imageId:screenshot?.id};
    },
    image(){return screenshot?.bytes;},
    enqueue({type,params=""}){
      if(typeof type!=="string"||!Object.hasOwn(maaActions,type))throw Error("未知任务");
      if(!online())throw Error("MAA 尚未连接，请先配置本机远程控制。");
      if(typeof params!=="string"||params.length>200||(type.startsWith("Settings-")&&!params.trim()))throw Error("请填写有效的设置值");
      return schedule(type,params);
    },
    cancel(id){
      const job=jobs.get(id);
      if(!job)return;
      if(job.status==="等待领取"){jobs.delete(id);return;}
      if(job.status==="已下发"&&job.type!=="StopTask"){
        if(!online()){
          job.status="结果未知";
          job.note="连接已中断，停止指令未下发。请核对 MAA。";
          return;
        }
        schedule("StopTask","",id);
        job.status="已请求停止";
      }
    },
    poll(data){
      if(typeof data?.device!=="string"||!data.device.trim())return {tasks:[]};
      if(device&&device!==data.device){
        if(online())return {tasks:[]};
        screenshot=null;
        for(const job of jobs.values()){
          if(["等待领取","已下发","已请求停止","结果未知"].includes(job.status)){
            job.note=job.status==="等待领取"?"设备已切换，任务未下发。":"设备已切换，原任务结果未知。";
            job.status="已失效";
          }
        }
      }
      device=data.device;lastPoll=Date.now();
      const tasks=[];
      for(const job of jobs.values()){
        if(["等待领取","已下发"].includes(job.status)){
          job.status="已下发";tasks.push({id:job.id,type:job.type,params:job.params});
        }
      }
      return {tasks};
    },
    report(data){
      if(!device||data?.device!==device||!["SUCCESS","FAILED"].includes(data.status)||typeof data.task!=="string")return;
      // StopTask is global. A finished task must not stop the next one.
      for(const pending of jobs.values()){
        if(pending.target===data.task&&pending.status==="等待领取")jobs.delete(pending.id);
      }
      const job=jobs.get(data.task);
      if(!job||!["已下发","已请求停止","结果未知"].includes(job.status))return;
      job.status=data.status;
      job.note="";
      const target=jobs.get(job.target);
      if(target?.status==="已请求停止"){
        target.status="结果未知";
        target.note=data.status==="SUCCESS"?"停止指令已回报成功，原任务尚无回执。":"停止指令已回报失败，请核对 MAA。";
      }
      if(job.type.startsWith("CaptureImage")&&data.status==="SUCCESS"){
        const bytes=Buffer.from(String(data.payload||""),"base64");
        if(bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a")screenshot={id:job.id,bytes};
        else {job.status="FAILED";job.note="截图数据无效";}
      }else if(job.type==="HeartBeat"&&data.status==="SUCCESS")job.note=String(data.payload||"空闲").slice(0,160);
    }
  };
}
