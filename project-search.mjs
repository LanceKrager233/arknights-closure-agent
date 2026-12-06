import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const defaultProjectRoot=process.env.RIIC_PROJECT_DIR?.trim()||path.dirname(fileURLToPath(import.meta.url));
const include=["*.md","*.ts","*.tsx","*.js","*.mjs","*.json","*.css","*.sql","*.yml","*.yaml","*.toml"];
const exclude=["!**/node_modules/**","!**/.git/**","!**/.output/**","!**/dist/**","!**/coverage/**","!**/playwright-report/**","!**/.env*","!**/*secret*","!**/*credential*","!**/bin/infra-cli*"];

function terms(query){return [...new Set(query.toLowerCase().match(/[a-z][a-z0-9_.-]{2,}|[\p{Script=Han}]{2,}/gu)||[])].sort((a,b)=>b.length-a.length).slice(0,8);}
function escapeRegex(value){return value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");}

export async function searchProject(query,{root=defaultProjectRoot,maxBytes=24000}={}){
  const words=terms(query);if(!words.length)return{query,matches:"",projectRoot:root};
  const args=["--line-number","--column","--context","2","--max-count","12","--color","never","--ignore-case"];
  for(const glob of include)args.push("--glob",glob);
  for(const glob of exclude)args.push("--glob",glob);
  args.push(words.map(escapeRegex).join("|"),".");
  try{const{stdout}=await promisify(execFile)("rg",args,{cwd:root,maxBuffer:1024*1024,windowsHide:true});return{query,matches:stdout.slice(0,maxBytes),projectRoot:root,truncated:stdout.length>maxBytes};}
  catch(error){if(error.code===1)return{query,matches:"",projectRoot:root,truncated:false};throw error;}
}

export function projectSearchTool(root=defaultProjectRoot){return createTool({id:"search_project",description:"检索本机 riic.autos / RIIC-Web 全仓公开源码、文档、协议和测试，返回文件路径、行号与上下文。项目架构、功能实现、API、排班流程、数据边界或代码行为问题必须调用。不会读取密钥、环境文件、用户数据、构建产物或私有求解器。",inputSchema:z.object({query:z.string().trim().min(2).max(200)}),execute:async({query})=>searchProject(query,{root})});}
