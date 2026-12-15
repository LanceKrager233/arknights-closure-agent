import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const assistantRoot=path.dirname(fileURLToPath(import.meta.url));
export const defaultProjectRoot=process.env.RIIC_PROJECT_DIR?.trim()||assistantRoot;
const include=["*.py","*.html","*.md","*.ts","*.tsx","*.js","*.mjs","*.json","*.css","*.sql","*.yml","*.yaml","*.toml"];
const exclude=[
  "**/{node_modules,dist,build,out,coverage,playwright-report,test-results}/**",
  "/{work,output,outputs}/**","**/{logs,user-data}/**","**/{box,box-*,*-box,*.box}.json",
  "**/server/{storage,feedback}/**","**/bin/data/**","**/bin/infra-cli*","**/docs/internal/**",
  "**/.*/**","**/.env*","**/AGENTS*.md","**/*secret*","**/*credential*",
  "**/*cookie*.json","**/*token*.json","**/*key*.json","**/*.local.*"
];

function terms(query){
  const words=query.normalize("NFKC").toLowerCase().match(/[a-z][a-z0-9_.-]{1,}|[\p{Script=Han}]{2,}/gu)??[];
  return [...new Set(words)].sort((a,b)=>b.length-a.length).slice(0,8);
}

function runSearch(words,root,maxBytes,signal){
  signal?.throwIfAborted();
  const args=["--no-config","--no-require-git","--line-number","--column","--context","2",
    "--max-count","12","--max-columns","1200","--color","never","--ignore-case","--fixed-strings"];
  // Positive --glob overrides .gitignore. A custom file type only narrows the list.
  for(const glob of include)args.push("--type-add","projectsrc:"+glob);
  args.push("--type","projectsrc");
  for(const glob of exclude)args.push("--iglob","!"+glob);
  for(const word of words)args.push("-e",word);
  args.push(".");

  return new Promise((resolve,reject)=>{
    const child=spawn("rg",args,{cwd:root,windowsHide:true,signal,stdio:["ignore","pipe","ignore"]});
    const decoder=new StringDecoder("utf8");
    let matches="",remaining=maxBytes,truncated=false;
    child.on("error",reject);
    child.stdout.on("error",reject);
    child.stdout.on("data",buffer=>{
      if(truncated)return;
      matches+=decoder.write(buffer.subarray(0,remaining));
      remaining-=buffer.length;
      if(remaining<0){
        truncated=true;
        child.kill();
      }
    });
    child.on("close",code=>{
      if(!truncated&&code!==0&&code!==1){
        reject(new Error("源码检索失败，请检查 rg 和项目目录读取权限。"));
        return;
      }
      // A truncated final byte sequence stays in the decoder rather than becoming U+FFFD.
      resolve({matches,truncated});
    });
  });
}

export async function searchProject(query,{root=defaultProjectRoot,maxBytes=24000,signal}={}){
  const words=terms(query);
  if(!words.length||maxBytes<=0)return {query,matches:"",projectRoot:root,truncated:false};
  return {query,projectRoot:root,...await runSearch(words,root,maxBytes,signal)};
}

export function projectSearchTool(root=defaultProjectRoot){
  const project=path.resolve(root)===assistantRoot?"可露希尔独立助手":"RIIC_PROJECT_DIR 配置的项目";
  return createTool({
    id:"search_project",
    description:"检索本机"+project+"的源码、文档、协议和测试，返回相对路径、行号与上下文。查询 RIIC-Web 需将 RIIC_PROJECT_DIR 指向对应仓库。",
    inputSchema:z.object({query:z.string().trim().min(2).max(200)}),
    execute:async({query},{abortSignal}={})=>{
      try{
        const {matches,truncated}=await searchProject(query,{root,signal:abortSignal});
        return {query,project,matches,truncated};
      }catch(error){
        if(error.name==="AbortError")throw error;
        return {query,project,matches:"",truncated:false,error:"源码检索失败，请确认已安装 rg 且项目目录可读取。"};
      }
    }
  });
}
