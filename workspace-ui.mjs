import "./gacha-ui.mjs";
const el=id=>document.getElementById(id);
function line(parent,text){
  const row=document.createElement("div");row.className="entry-line";
  const name=document.createElement("span");name.textContent=text;row.append(name);parent.append(row);return row;
}
function actionButton(parent,label,handler,errorTarget){
  const b=document.createElement("button");b.type="button";b.textContent=label;
  b.onclick=async()=>{b.disabled=true;try{await handler();}catch(e){errorTarget.textContent=e.message;}finally{b.disabled=false;}};
  parent.append(b);return b;
}
function onClick(id,handler,error){
  el(id).onclick=async()=>{const b=el(id);b.disabled=true;try{await handler();}catch(e){el(error).textContent=e.message;}finally{b.disabled=false;}};
}
for(const b of document.querySelectorAll("[data-close]"))b.onclick=()=>b.closest("dialog").close();

async function account(action,args={}){
  const r=await fetch("/account",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...args})});
  const data=await r.json();if(!r.ok)throw Error(data.error||"账号服务暂不可用。");return data;
}
let cloudUser;
async function showAccount(){
  const dialog=el("cloud-panel");if(!dialog.open)dialog.showModal();
  el("cloud-msg").textContent="";el("wallet-content").replaceChildren();
  el("cloud-state").textContent="正在读取登录状态…";
  el("cloud-wallet").hidden=true;el("cloud-logout").hidden=true;
  const user=await account("profile");cloudUser=user.id;
  el("cloud-state").textContent=user.connected?"已连接 RIIC · "+user.name:"登录后可查看网站积分与充值订单。";
  el("cloud-login").hidden=!!user.connected;el("cloud-wallet").hidden=!user.connected;el("cloud-logout").hidden=!user.connected;
  if(user.connected)await showWallet();
}
function checkout(parent,url){
  const target=new URL(url);if(target.protocol!=="https:")throw Error("收银台地址无效。");
  const a=document.createElement("a");a.href=target.href;a.rel="noopener noreferrer";a.target="_blank";a.textContent="前往收银台";parent.append(a);
}
const orderKeys=new Map();
function retryKey(scope){
  if(orderKeys.has(scope))return orderKeys.get(scope);
  let key;try{key=sessionStorage.getItem(scope);}catch{}
  key||=crypto.randomUUID();orderKeys.set(scope,key);
  try{sessionStorage.setItem(scope,key);}catch{}
  return key;
}
async function showWallet(){
  const data=await account("wallet"),root=el("wallet-content"),user=cloudUser;
  root.replaceChildren();line(root,"可用积分 · "+data.wallet.totalPoints);
  for(const product of data.products){
    const row=line(root,product.name+" · ¥"+(product.amountFen/100).toFixed(2));
    const b=actionButton(row,"创建订单",async()=>{
      const scope="closure.order."+user+"."+product.id;
      const order=await account("order",{productId:product.id,key:retryKey(scope)});
      el("cloud-msg").textContent="订单 "+order.customOrderId+" 已创建。支付后刷新余额查看到账结果。";
      b.remove();checkout(row,order.paymentUrl);
      orderKeys.delete(scope);try{sessionStorage.removeItem(scope);}catch{}
    },el("cloud-msg"));b.disabled=!product.checkoutConfigured;
  }
  for(const order of data.orders.slice(0,8)){
    const row=line(root,(order.customOrderId||order.id)+" · "+({pending:"待支付",paid:"已付款",cancelled:"已取消"}[order.status]||order.status));
    if(order.status==="pending"&&order.paymentUrl)checkout(row,order.paymentUrl);
  }
}
onClick("account-open",showAccount,"cloud-msg");
onClick("cloud-login",async()=>{const data=await account("login");location.assign(data.url);},"cloud-msg");
onClick("cloud-wallet",showWallet,"cloud-msg");
onClick("cloud-logout",async()=>{await account("logout");cloudUser=null;await showAccount();},"cloud-msg");
if(location.hash==="#account")showAccount().catch(e=>{el("cloud-msg").textContent=e.message;});

let detailsVersion=0;
async function roleDetails(){
  const version=++detailsVersion;
  const role=el("role-list").value||null;setRole(role);
  const root=el("goals-list");root.replaceChildren();el("role-scan-info").textContent="";
  el("goal-add").disabled=!role;
  el("role-delete").disabled=!role||workspaceContext().busy;
  const ark=workspaceContext().game==="arknights";
  el("scan-actions").hidden=!ark||!role;el("reserve-editor").hidden=!ark;
  if(!role)return;
  const [goals,summary,names]=await Promise.all([playerApi("goals",{role}),ark?playerApi("summary",{role}):null,ark?catalogData("/data/item-names.json").catch(()=>({})):{}]);
  if(version!==detailsVersion||workspaceContext().role!==role)return;
  if(ark)el("role-scan-info").textContent=["OperBox","Depot"].map(k=>(k==="Depot"?"仓库":"干员")+" · "+(summary[k]?summary[k].count+" 项，"+new Date(summary[k].observed).toLocaleDateString():"尚未识别")).join(" / ");
  for(const g of goals){
    const hold=Object.entries(g.reserves).map(([id,n])=>(names[id]||id)+" × "+n).join("、");
    const row=line(root,g.title+(hold?" · 已预留 "+hold:""));
    actionButton(row,"移除",async()=>{await playerApi("removeGoal",{role,id:g.id});await roleDetails();},el("role-msg"));
  }
}
async function showRoles(){
  const {game,role}=workspaceContext(),dialog=el("role-panel");
  if(!dialog.open)dialog.showModal();el("role-msg").textContent="";
  for(const id of ["role-list","role-add","role-delete","goal-add"])el(id).disabled=true;
  el("goals-list").replaceChildren();el("role-scan-info").textContent="正在读取档案…";el("scan-actions").hidden=true;
  const options=game==="arknights"?{Official:"官服",Bilibili:"B 服",txwy:"繁中服",YoStarEN:"国际服",YoStarJP:"日服",YoStarKR:"韩服"}:{CN:"国服",Global:"国际服"};
  el("role-server").replaceChildren(...Object.entries(options).map(([k,v])=>new Option(v,k)));
  const rows=(await playerApi("roles")).filter(r=>r.game===game);
  if(!dialog.open||workspaceContext().game!==game)return;
  const {busy}=workspaceContext();
  el("role-list").disabled=el("role-add").disabled=busy;
  if(busy)el("role-msg").textContent="任务进行中，结束后可重新打开面板切换角色。";
  const sel=el("role-list");sel.replaceChildren(new Option("请选择角色",""),...rows.map(r=>new Option((options[r.server]||r.server)+" · "+r.uid,r.id)));
  if(rows.some(r=>r.id===role))sel.value=role;
  await roleDetails();
}
el("role-list").onchange=()=>roleDetails().catch(e=>el("role-msg").textContent=e.message);
onClick("player-open",showRoles,"role-msg");
onClick("role-add",async()=>{
  const role=await playerApi("addRole",{game:workspaceContext().game,server:el("role-server").value,uid:el("role-uid").value.trim()});
  setRole(role.id);el("role-uid").value="";await showRoles();
},"role-msg");
onClick("role-delete",async()=>{
  const role=workspaceContext().role;if(!role||!confirm("删除此角色在本机的全部快照、抽卡记录和养成目标？"))return;
  await playerApi("eraseRole",{role});setRole(null);await showRoles();
},"role-msg");
onClick("goal-add",async()=>{
  const {role,game}=workspaceContext();
  await playerApi("addGoal",{role,title:el("goal-title").value,item:game==="arknights"?el("reserve-item").value.trim():"",count:game==="arknights"?Number(el("reserve-count").value):0});
  el("goal-title").value=el("reserve-item").value=el("reserve-count").value="";await roleDetails();
},"role-msg");
document.querySelectorAll("[data-scan]").forEach(b=>b.onclick=()=>{
  if(!workspaceContext().role)return;el("role-panel").close();
  send(b.dataset.scan==="OperBox"?"识别干员":"识别仓库");
});
