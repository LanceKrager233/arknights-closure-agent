const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("riicDesktop",{
  run:request=>ipcRenderer.invoke("riic:command",request)
});
let pages=[];
window.addEventListener("DOMContentLoaded",()=>{
  const modalObserver=new MutationObserver(()=>{
    ipcRenderer.send("riic:modal",Boolean(document.querySelector("dialog[open]")));
  });
  modalObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:["open"]});
  const style=document.createElement("style");
  style.textContent=`
    body.riic-open main{width:calc(var(--left) - 6px)}
    body.riic-open main:not(.collapsed){grid-template-columns:210px minmax(0,1fr)}
    .riic-open .head{gap:8px;padding:0 12px;flex-wrap:wrap;height:auto;min-height:52px}
    .riic-open .head h1{min-width:55px;max-width:160px}
    .riic-open .panel{padding:18px}
    .riic-open nav{padding:0 14px;gap:15px}
    #riic-tools{position:fixed;left:var(--left);right:0;top:0;height:50px;display:flex;align-items:center;gap:10px;padding:0 14px;background:white;border-bottom:1px solid #dae1e5;font-size:14px}
    #riic-tools select,#riic-tools button{border:0;background:#eef3f6;color:#294e61;border-radius:7px;padding:6px 10px;font:inherit}
    #riic-tools span{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#526573}
    #riic-grip{position:fixed;left:calc(var(--left) - 6px);width:6px;top:0;bottom:0;background:#e4eaee;cursor:col-resize;touch-action:none}
    #riic-grip:hover{background:#83abc0}
    #riic-toggle{color:#256283;font-weight:600}
  `;
  document.head.append(style);
  const bar=document.createElement("div");bar.id="riic-tools";
  bar.innerHTML='<strong>RIIC</strong><button title="后退">←</button><button title="刷新">↻</button><select aria-label="网站页面"></select><span>riic.autos</span><button title="按当前干员与布局计算，确认后换班">自动排班</button><button title="收起网站">收起</button>';
  const grip=document.createElement("div");grip.id="riic-grip";
  const toggle=document.createElement("button");toggle.id="riic-toggle";toggle.textContent="RIIC 网站";
  document.querySelector("nav").append(toggle);document.body.append(bar,grip);
  const [back,reload,plan,close]=bar.querySelectorAll("button"),select=bar.querySelector("select"),label=bar.querySelector("span");
  const split=value=>ipcRenderer.send("riic:split",value);
  const run=async request=>{const result=await ipcRenderer.invoke("riic:command",request);if(result)label.textContent=result};
  back.onclick=()=>run({action:"back"});reload.onclick=()=>run({action:"reload"});
  plan.onclick=()=>{
    const input=document.querySelector("#chat-input");
    if(!input||input.value.trim()){label.textContent="请先保留草稿或发送当前消息";return}
    if(document.body.dataset.game!=="arknights"){label.textContent="请切回罗德岛";return}
    input.value="帮我排个班";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.form.requestSubmit();
  };
  close.onclick=()=>split(false);toggle.onclick=()=>split(bar.hidden);
  select.onchange=()=>run({page:select.value});
  grip.onpointerdown=e=>grip.setPointerCapture(e.pointerId);
  grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))split(e.clientX)};
  ipcRenderer.on("riic:status",(_,name)=>{label.textContent=name;if(pages.includes(name))select.value=name});
  ipcRenderer.on("riic:layout",(_,{x,shown,routes})=>{
    if(!pages.length){
      pages=routes;select.replaceChildren(...pages.map(page=>new Option(page,page)));
      if(!document.querySelector("main").classList.contains("collapsed"))document.querySelector(".toggle").click();
    }
    document.body.classList.toggle("riic-open",shown);
    document.body.style.setProperty("--left",x+"px");
    bar.hidden=grip.hidden=!shown;toggle.setAttribute("aria-pressed",String(shown));
  });
});
