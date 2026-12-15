import {randomBytes,createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile,rename,rm} from "node:fs/promises";
import {homedir} from "node:os";
import path from "node:path";
import {protectSecret,unprotectSecret} from "./model-settings.mjs";

const file=path.join(process.env.LOCALAPPDATA||homedir(),"RIIC-Butler","website-device.json");
const site=new URL(process.env.RIIC_WEBSITE_ORIGIN||"https://riic.autos").origin;
if(!site.startsWith("https://")&&!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(site))throw Error("RIIC 网站地址需使用 HTTPS 或本机回环地址。");
const pending=new Map();
function endpoint(action){const url=new URL("/api/billing",site);url.searchParams.set("desktop",action);return url;}
async function token(){
  try{const saved=JSON.parse(await readFile(file,"utf8"));return saved.origin===site?await unprotectSecret(saved.protectedToken):null;}
  catch(e){if(e.code==="ENOENT")return null;throw Error("无法读取本机 RIIC 登录信息。");}
}
async function cloud(op,{method="GET",body,bearer,key}={}){
  const headers={"Accept":"application/json"};
  if(body)headers["Content-Type"]="application/json";
  if(bearer)headers.Authorization="Bearer "+bearer;
  if(key)headers["Idempotency-Key"]=key;
  const res=await fetch(endpoint(op),{method,headers,body:body?JSON.stringify(body):undefined,redirect:"error",signal:AbortSignal.timeout(15000)});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw Error(typeof data.error==="string"?data.error:"RIIC 网站暂未提供桌面服务或登录已失效。");
  return data;
}
export async function accountAction(action,body,port){
  if(action==="login"){
    const verifier=randomBytes(32).toString("base64url"),state=randomBytes(32).toString("base64url");
    for(const [k,v] of pending)if(v.expires<Date.now())pending.delete(k);
    if(pending.size>=8)pending.delete(pending.keys().next().value);
    pending.set(state,{verifier,expires:Date.now()+300000});
    const url=endpoint("authorize");url.searchParams.set("port",String(port));url.searchParams.set("state",state);
    url.searchParams.set("challenge",createHash("sha256").update(verifier).digest("base64url"));return {url:url.href};
  }
  if(action==="callback"){
    const grant=pending.get(body.state);pending.delete(body.state);
    if(!grant||grant.expires<Date.now()||!/^[A-Za-z0-9_-]{43}$/.test(body.code||""))throw Error("登录请求已过期。");
    const reply=await cloud("exchange",{method:"POST",body:{code:body.code,verifier:grant.verifier}});
    if(!/^[A-Za-z0-9_-]{43}$/.test(reply.token||""))throw Error("请先部署支持桌面授权的 RIIC 网站版本。");
    const temp=file+"."+randomUUID();await mkdir(path.dirname(file),{recursive:true});
    try{await writeFile(temp,JSON.stringify({origin:site,protectedToken:await protectSecret(reply.token)}),{mode:0o600});await rename(temp,file);}finally{await rm(temp,{force:true});}
    return {connected:true};
  }
  const bearer=await token();
  if(action==="profile"&&!bearer)return {connected:false,site};
  if(!bearer)throw Error("请先连接 RIIC 账号。");
  if(action==="profile")return {connected:true,site,...await cloud("profile",{bearer})};
  if(action==="wallet")return cloud("wallet",{bearer});
  if(action==="order")return cloud("order",{method:"POST",bearer,body:{productId:body.productId},key:body.key});
  if(action==="logout"){
    await cloud("revoke",{method:"POST",bearer});await rm(file,{force:true});return {connected:false};
  }
  throw Error("未知账号操作。");
}
