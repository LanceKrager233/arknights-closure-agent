import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chatWithModel, makeAssistant } from "./assistant.mjs";

import { pickEntry } from "./desktop-game.mjs";
import { pickMaaEntry } from "./desktop-maa.mjs";
import { clearModelSettings, publicModelSettings, readModelSettings, saveModelSettings } from "./model-settings.mjs";
import operators from "./data/operator-catalog.json" with {type:"json"};
import path from "node:path";

const port = 5218;
const origin = "http://127.0.0.1:" + port;
const assistant = makeAssistant();
const files = new Map([
  ["/", ["text/html; charset=utf-8", new URL("./desk.html", import.meta.url)]],
  ["/closure.webp", ["image/webp", new URL("./public/closure.webp", import.meta.url)]],
]);
const portraits=new Map(operators.map(op=>[op.id,new URL("./public/operator-portraits/"+path.basename(new URL(op.portrait,"http://local").pathname),import.meta.url)]));
createServer(async (req,res) => {
  const send = (status,type,data) => {res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff"});res.end(data);};
  try {
    if (req.headers.host !== "127.0.0.1:"+port) return send(403,"text/plain","Forbidden");
    if (req.method === "GET" && files.has(req.url)) {
      const [type,file] = files.get(req.url);
      return send(200,type,await readFile(file));
    }
    if(req.method==="GET"&&req.url.startsWith("/operator-portrait/")){const id=decodeURIComponent(req.url.slice("/operator-portrait/".length));const file=portraits.get(id);if(!file)return send(404,"text/plain","Not found");return send(200,"image/webp",await readFile(file));}
    if (req.method === "GET" && req.url === "/model-settings") return send(200,"application/json",JSON.stringify(await publicModelSettings()));
    if(!["POST","DELETE"].includes(req.method) || !["/chat", "/game-entry/official", "/game-entry/emulator", "/maa-entry", "/model-settings"].includes(req.url)) return send(404,"text/plain","Not found");
    if(req.headers.origin !== origin || req.headers["content-type"] !== "application/json") return send(403,"text/plain","Forbidden");
    if (req.url.startsWith("/game-entry/")) {
      const kind=req.url.endsWith("/emulator")?"emulator":"official";
      const entry = await pickEntry(kind);
      return send(200,"application/json", JSON.stringify({entry,kind}));
    }
    if(req.url==="/maa-entry"){const entry=await pickMaaEntry();return send(200,"application/json",JSON.stringify({entry}));}
    const chunks=[]; let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>32768)return send(413,"text/plain","Too large");chunks.push(chunk);}
    let data;
    try {data=JSON.parse(Buffer.concat(chunks));} catch { return send(400,"text/plain","Invalid JSON"); }
    if (req.url === "/model-settings") {
      if (req.method === "DELETE") { await clearModelSettings(); return send(200,"application/json",JSON.stringify({configured:false})); }
      const previous = await readModelSettings();
      const saved = await saveModelSettings({...data,apiKey:data.apiKey?.trim() || previous?.apiKey});
      return send(200,"application/json",JSON.stringify(saved));
    }
    if(typeof data?.message !== "string" || !data.message.trim() || data.message.length>500) return send(400,"text/plain","Invalid message");
    if (data.mode === "model") {
      const saved = await readModelSettings();
      if (!saved) return send(400,"application/json",JSON.stringify({text:"请先保存模型和 API Key。",source:"模型设置"}));
      const history = Array.isArray(data.history) ? data.history.slice(-12).filter(item =>
        ["user","assistant"].includes(item?.role) && typeof item.content === "string" && item.content.length <= 2000
      ).map(({role,content}) => ({role,content})) : [];
      const messages = [...history, {role:"user",content:data.message}];
      const model = { id:saved.model, apiKey:saved.apiKey, ...(saved.baseURL ? {url:saved.baseURL} : {}), api:"chat" };
      return send(200,"application/json",JSON.stringify(await chatWithModel({model,messages})));
    }
    const run = await assistant.createRun();
    const result = await run.start({inputData:{message:data.message}});
    if(result.status!=="success") throw Error("tool failed");
    send(200,"application/json",JSON.stringify(result.result));
  } catch(error) { send(500,"application/json",JSON.stringify({text:error?.message||"工具执行失败。请确认本机入口配置正确。",source:"执行失败"})); }
}).listen(port,"127.0.0.1",()=>console.log(origin));
