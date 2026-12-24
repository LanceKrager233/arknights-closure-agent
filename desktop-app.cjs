const {setTimeout:delay}=require("node:timers/promises");
const {app,BrowserWindow,WebContentsView,ipcMain,dialog}=require("electron");
const path=require("node:path");
const {spawn}=require("node:child_process");
const site="https://riic.autos";
const port=app.isPackaged?"5248":"5238";
const local="http://127.0.0.1:"+port+"/";
const routes=require("./riic-pages.cjs");
const {scheduleController}=require("./riic-schedule.cjs");
const scheduleKey=require("node:crypto").randomUUID();
let server, quitting=false;
function ensureServer(){
  return new Promise((resolve,reject)=>{
    const runtime=app.isPackaged?path.join(process.resourcesPath,"runtime","node.exe"):process.env.npm_node_execpath||"node";
    server=spawn(runtime,["desk.mjs"],{
      cwd:__dirname,windowsHide:true,stdio:["ignore","ignore","pipe","ipc"],
      env:{...process.env,RIIC_BUTLER_PORT:port,RIIC_SCHEDULE_KEY:scheduleKey,RIIC_DESKTOP_CHILD:"1"}
    });
    let ready=false,diagnostic="";
    const timer=setTimeout(()=>fail("本地服务启动超过 30 秒，请重新打开可露希尔。"),30000);
    function fail(message){clearTimeout(timer);reject(Error(message))}
    server.stderr.setEncoding("utf8");
    server.stderr.on("data",chunk=>{if(!ready)diagnostic=(diagnostic+chunk).slice(-8192)});
    server.once("error",()=>fail("无法启动本地运行时，请检查程序文件是否完整。"));
    server.once("exit",code=>{
      if(quitting)return;
      if(!ready){
        if(diagnostic.includes("EADDRINUSE"))return fail(port+" 端口已被占用，请关闭其他助手实例后再试。");
        if(diagnostic.includes("MODULE_NOT_FOUND"))return fail("本地服务缺少依赖，请重新安装可露希尔。");
        return fail("本地服务启动失败，退出码 "+code+"。");
      }
      dialog.showErrorBox("可露希尔","本地服务意外退出，任务结果未知。请核对游戏状态后重新打开助手。");
      app.quit();
    });
    server.on("message",message=>{
      if(message?.type!=="ready"||message.origin+"/"!==local)return;
      ready=true;
      clearTimeout(timer);
      resolve();
    });
  });
}
function createDesktop(){
  const win=new BrowserWindow({width:1580,height:970,minWidth:1010,minHeight:640,autoHideMenuBar:true,title:"可露希尔 · RIIC",backgroundColor:"#f3f5f7",webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,"desktop-preload.cjs")}});
  const chat=win.webContents;
  const panel=new WebContentsView({webPreferences:{partition:"persist:riic-site",sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.contentView.addChildView(panel);
  const web=panel.webContents;
  let split=.43,shown=true,busy=false,modal=false;
  function layout(){
    const [width,height]=win.getContentSize();
    const x=Math.round(Math.max(440,Math.min(width-480,width*split)));
    panel.setVisible(shown&&!modal);
    panel.setBounds({x,y:50,width:width-x,height:height-50});
    chat.send("riic:layout",{x:shown?x:width,shown,routes:Object.keys(routes)});
  }
  win.on("resize",layout);
  chat.on("did-finish-load",layout);
  chat.on("will-navigate",(event,url)=>{if(url!==local)event.preventDefault()});
  chat.setWindowOpenHandler(()=>({action:"deny"}));
  const allowed=url=>new URL(url).origin===site;
  for(const event of ["will-navigate","will-redirect"])web.on(event,(ev,url)=>{if(!allowed(url))ev.preventDefault()});
  web.setWindowOpenHandler(({url})=>{
    if(allowed(url))web.loadURL(url).catch(()=>{});
    else if(url.startsWith("https://"))dialog.showMessageBox(win,{message:"在系统浏览器打开外部链接？",detail:new URL(url).hostname,buttons:["取消","打开"],cancelId:0}).then(({response})=>{if(response===1)require("electron").shell.openExternal(url)});
    return {action:"deny"};
  });
  web.session.setPermissionRequestHandler((_wc,_perm,answer)=>answer(false));
  const trusted=e=>e.sender===chat&&e.senderFrame===chat.mainFrame&&chat.getURL()===local;
  ipcMain.on("riic:modal",(event,open)=>{
    if(!trusted(event))return;
    modal=Boolean(open);
    panel.setVisible(shown&&!modal);
  });
  ipcMain.on("riic:split",(event,x)=>{
    if(!trusted(event))return;
    if(typeof x==="boolean")shown=x;
    else if(Number.isFinite(x))split=x/win.getContentSize()[0];
    layout();
  });
  function status(text){if(!chat.isDestroyed())chat.send("riic:status",text)}
  function pageName(){
    const url=new URL(web.getURL());
    return Object.keys(routes).find(key=>routes[key]===url.pathname)||url.pathname.slice(0,50);
  }
  web.on("did-start-loading",()=>status("加载中…"));
  web.on("did-stop-loading",()=>status(allowed(web.getURL())?pageName():"加载失败，请刷新"));
  web.on("did-navigate-in-page",()=>status(pageName()));
  const schedule=scheduleController(web,async data=>{
    const response=await fetch(local+"riic/dispatch",{method:"POST",headers:{"content-type":"application/json","x-riic-schedule":scheduleKey,origin:new URL(local).origin},body:JSON.stringify(data)});
    const result=await response.json();
    if(!response.ok)throw Error(result.text||"换班请求失败。");
    return result;
  });
  async function command(request){
    const {page,term,action}=request;
    if(["schedule","dispatch","discard"].includes(action)){
      try{return await schedule(request)}catch(error){return {text:"博士，"+error.message}}
    }
    shown=true;layout();
    if(action==="back"){if(web.navigationHistory.canGoBack())web.navigationHistory.goBack();return}
    if(action==="reload"){web.reload();return}
    if(action==="read"){
      if(!allowed(web.getURL()))throw Error();
      const summary=await web.executeJavaScript('document.body.innerText.split("\\n").filter(s=>/^(?:\\d+ 名干员|已选目标|等待排班|未登录|已选标签|等待结果|已生成)/.test(s)).slice(0,5)');
      return "当前页面是"+pageName()+"。"+[...new Set(summary)].join(" · ");
    }
    if(!Object.hasOwn(routes,page))throw Error();
    const target=site+routes[page];
    if(web.getURL().split(/[?#]/)[0]!==target)await web.loadURL(target);
    if(!allowed(web.getURL())||pageName()!==page)throw Error();
    if(!term)return "已打开"+page+"。";
    const placeholder=page==="技能Wiki"?"搜索干员名称/技能名称/技能效果":page==="养成计算"?"搜索素材":null;
    if(!placeholder||typeof term!=="string"||term.length>60)throw Error();
    for(let i=0;i<30;i++){
      if(pageName()!==page||!allowed(web.getURL()))throw Error();
      const filled=await web.executeJavaScript("("+fillSearch.toString()+")("+JSON.stringify(placeholder)+","+JSON.stringify(term)+")");
      if(filled){
        await delay(650);
        if(pageName()!==page)throw Error();
        const result=await web.executeJavaScript("("+readSearch.toString()+")("+JSON.stringify(placeholder)+")");
        if(result.value===term)return "已在"+page+"搜索「"+term+"」。"+result.count;
      }
      await delay(200);
    }
    return "打开了"+page+"，未能确认搜索结果，请检查网页。";
  }
  ipcMain.handle("riic:command",async(event,request)=>{
    if(!trusted(event))throw Error();
    if(busy)return "网站操作进行中，请稍后再试。";
    busy=true;
    try{return await command(request)}catch{return "网站操作未完成，请检查网络或页面后重试。"}finally{busy=false}
  });
  win.on("closed",()=>{if(!web.isDestroyed())web.close()});
  chat.loadURL(local);
  web.loadURL(site).catch(()=>status("加载失败，请刷新"));
}
function fillSearch(placeholder,value){
  const input=Array.from(document.querySelectorAll("input")).find(el=>el.placeholder===placeholder&&el.offsetWidth);
  if(!input)return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,value);
  input.dispatchEvent(new Event("input",{bubbles:true}));
  return true;
}
function readSearch(placeholder){
  return {value:Array.from(document.querySelectorAll("input")).find(el=>el.placeholder===placeholder)?.value,count:document.body.innerText.match(/\d+ 名干员/)?.[0]||""};
}
if(!app.requestSingleInstanceLock())app.quit();
else app.whenReady().then(ensureServer).then(createDesktop).catch(e=>{dialog.showErrorBox("可露希尔",e.message);app.quit()});
app.on("window-all-closed",()=>app.quit());
app.on("second-instance",()=>{
  const win=BrowserWindow.getAllWindows()[0];
  if(!win)return;
  if(win.isMinimized())win.restore();
  win.show();
  win.focus();
});
app.on("before-quit",()=>{quitting=true});
app.on("will-quit",()=>server?.kill());
