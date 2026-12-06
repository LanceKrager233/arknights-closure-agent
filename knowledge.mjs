import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const defaultKnowledgeRoot = process.env.RIIC_BUTLER_KB_DIR?.trim() || path.join(homedir(),"Documents","knowledge","RIIC-knowledge");
const cache = new Map();

function tokens(value) {
  const text=value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const out=new Set(text.match(/[a-z0-9_]+/g) ?? []);
  for(const group of text.match(/[\p{Script=Han}]+/gu) ?? []){
    if(group.length===1) out.add(group);
    for(let i=0;i<group.length-1;i++) out.add(group.slice(i,i+2));
  }
  return [...out];
}

function chunksOf(relative,text){
  text=text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,"");
  const lines=text.split(/\r?\n/), chunks=[]; let title=path.basename(relative,".md"), section="", body=[];
  const flush=()=>{const content=body.join("\n").trim();if(content)chunks.push({source:relative.replaceAll("\\","/"),title,section:section||title,content:content.slice(0,5000)});body=[];};
  for(const line of lines){const h=/^(#{1,3})\s+(.+)$/.exec(line);if(h){flush();if(h[1]==="#")title=h[2];section=h[2];}else body.push(line);}
  flush(); return chunks;
}

async function load(root){
  if(cache.has(root))return cache.get(root);
  const docs=path.join(root,"docs"), files=[];
  async function walk(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())await walk(full);else if(entry.name.endsWith(".md")&&entry.name!=="README.md")files.push(full);}}
  await walk(docs);
  const chunks=(await Promise.all(files.map(async file=>chunksOf(path.relative(root,file),await readFile(file,"utf8"))))).flat();
  for(const chunk of chunks){chunk.titleTokens=tokens(chunk.title+" "+chunk.section);chunk.bodyTokens=tokens(chunk.content);}
  cache.set(root,chunks); return chunks;
}

export async function searchKnowledge(query,{root=defaultKnowledgeRoot,limit=4}={}){
  const queryTokens=tokens(query), normalized=query.toLowerCase().replace(/\s+/g,"");
  const scored=(await load(root)).map(chunk=>{
    let score=0; for(const token of queryTokens){if(chunk.titleTokens.includes(token))score+=6;if(chunk.bodyTokens.includes(token))score+=1;}
    const haystack=(chunk.title+chunk.section+chunk.content).toLowerCase().replace(/\s+/g,"");if(normalized.length>1&&haystack.includes(normalized))score+=15;
    return {score,chunk};
  }).filter(item=>item.score>0).sort((a,b)=>b.score-a.score||a.chunk.source.localeCompare(b.chunk.source,"zh"));
  return scored.slice(0,limit).map(({score,chunk})=>({source:chunk.source,title:chunk.title,section:chunk.section,score,content:chunk.content}));
}

export function knowledgeTool(root=defaultKnowledgeRoot){return createTool({
  id:"search_knowledge",
  description:"检索本地 RIIC 与 MAA 知识库。机制、排班、组合、布局、MAA 连接/执行/协议问题必须先调用；返回带来源的正文片段。",
  inputSchema:z.object({query:z.string().trim().min(1).max(200)}),
  execute:async({query})=>({results:await searchKnowledge(query,{root}),knowledgeRoot:root}),
});}

