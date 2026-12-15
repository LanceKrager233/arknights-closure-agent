import aliases from "./data/material-aliases.json" with {type:"json"};
import operatorAliases from "./data/operator-aliases.json" with {type:"json"};
import operators from "./data/operator-catalog.json" with {type:"json"};
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const defaultKnowledgeRoot = process.env.RIIC_BUTLER_KB_DIR?.trim() || path.join(homedir(),"Documents","knowledge","RIIC-knowledge");
const cache = new Map();

function tokens(value) {
  const text=value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const out=new Set(text.match(/[a-z0-9_]+/g) ?? []);
  for(const group of text.match(/[\p{Script=Han}]+/gu) ?? []){
    if(group.length===1) out.add(group);
    for(let i=0;i<group.length-1;i++) out.add(group.slice(i,i+2));
  }
  return [...out];
}

const indexLifetime=15000;
const operatorNames=new Set(operators.map(op=>op.name).filter(name=>name.length>1));
const stopWords=new Set(tokens("为什么 怎么样 什么 是否 可以 有没有 怎么 我想 一下 请问 这个 那个 帮我 还有 哪些"));
function chunksOf(relative,text){
  const lines=text.split(/\r?\n/),chunks=[];
  let title=path.basename(relative,".md"),section=title,body=[],line=1,fence="";
  function flush(){
    while(body.length&&!body[0].trim()){body.shift();line++;}
    while(body.length&&!body.at(-1).trim())body.pop();
    if(body.length){
      const content=body.join("\n"),titleWords=tokens(title),sectionWords=tokens(section);
      let partLine=line;
      for(let offset=0;offset<content.length;offset+=4500){
        const part=content.slice(offset,offset+5000);
        chunks.push({source:relative.replaceAll("\\","/"),title,section,content:part,line:partLine,
          titleWords,sectionWords,bodyWords:tokens(part)});
        if(offset+part.length===content.length)break;
        partLine+=part.slice(0,4500).match(/\n/g)?.length??0;
      }
    }
    body=[];
  }
  let start=0;
  if(lines[0]?.trim()==="---"){const end=lines.slice(1).findIndex(l=>l.trim()==="---");if(end>=0)start=end+2;}
  line=start+1;
  for(let i=start;i<lines.length;i++){
    const value=lines[i],marker=/^\s*(`{3,}|~{3,})/.exec(value)?.[1];
    if(marker){if(!fence)fence=marker;else if(marker.startsWith(fence))fence="";}
    const heading=!fence&&/^(#{1,3})\s+(.+)/.exec(value);
    if(heading){flush();if(heading[1]==="#")title=heading[2];section=heading[2];line=i+2;}
    else body.push(value);
  }
  flush();return chunks;
}
async function indexFiles(root,previous){
  const files=new Map(),docs=path.join(root,"docs");
  async function walk(dir){
    for(const entry of await readdir(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      if(entry.isDirectory()){await walk(file);continue;}
      if(!entry.isFile()||!entry.name.toLowerCase().endsWith(".md"))continue;
      const meta=await stat(file),old=previous?.files.get(file);
      if(old?.mtime===meta.mtimeMs&&old.size===meta.size){files.set(file,old);continue;}
      files.set(file,{mtime:meta.mtimeMs,size:meta.size,chunks:chunksOf(path.relative(root,file),await readFile(file,"utf8"))});
    }
  }
  await walk(docs);
  if(previous&&files.size===previous.files.size&&[...files].every(([key,value])=>previous.files.get(key)===value))return previous;
  const postings=new Map();
  let size=0;
  for(const {chunks} of files.values())for(const chunk of chunks){
    size++;
    for(const [words,weight] of [[chunk.titleWords,1.8],[chunk.sectionWords,2.7],[chunk.bodyWords,1]]){
      for(const term of words){
        if(!postings.has(term))postings.set(term,new Map());
        const hits=postings.get(term);
        hits.set(chunk,(hits.get(chunk)??0)+weight);
      }
    }
  }
  return {files,size,postings};
}
async function load(root){
  let entry=cache.get(root);
  if(!entry){entry={checked:0,index:null,pending:null};cache.set(root,entry);}
  if(entry.index&&Date.now()-entry.checked<indexLifetime)return entry.index;
  entry.pending??=indexFiles(root,entry.index).then(index=>{
    entry.index=index;entry.checked=Date.now();return index;
  }).finally(()=>{entry.pending=null;});
  return entry.pending;
}
function queryConcepts(query){
  const normalized=query.normalize("NFKC").toLowerCase(),names=new Set();
  for(const name of operatorNames)if(normalized.includes(name.toLowerCase()))names.add(name);
  for(const {aliases,names:related} of operatorAliases.entries){
    if(aliases.some(alias=>alias.length>=2 && !/^\d+$/.test(alias)&&normalized.includes(alias.toLowerCase())))
      for(const name of related)names.add(name);
  }
  const materials=[];
  for(const [alias,target] of Object.entries(aliases)){
    if(normalized===alias.toLowerCase() || (alias.length>=2 && normalized.includes(alias.toLowerCase())))materials.push(...[target].flat());
  }
  return {names:[...names],terms:tokens([query,...names,...materials].join(" ")).filter(t=>!stopWords.has(t))};
}
export async function searchKnowledge(query,{root=defaultKnowledgeRoot,limit=4}={}){
  const {size,postings}=await load(root),{names,terms}=queryConcepts(query);
  const weighted=[],scores=new Map();
  for(const term of terms){
    const hits=postings.get(term);
    if(!hits)continue;
    const w=Math.log1p((size+.5)/(hits.size+.5));
    weighted.push([term,w]);
    for(const [chunk,weight] of hits)scores.set(chunk,(scores.get(chunk)??0)+w*weight);
  }
  const scored=[];
  for(let [chunk,score] of scores){
    if(names.length){
      const matches=names.filter(n=>chunk.content.includes(n)||chunk.section.includes(n)||chunk.title.includes(n));
      if(!matches.length)score*=.55;
      if(matches.length===names.length)score+=6*names.length;
      if(names.some(n=>chunk.section.includes(n)))score+=8;
    }
    scored.push({score,chunk});
  }
  scored.sort((a,b)=>b.score-a.score||a.chunk.source.localeCompare(b.chunk.source,"zh")||a.chunk.line-b.chunk.line);
  const results=[],perFile=new Map();
  for(const {score,chunk} of scored){
    if(results.length>=limit)break;
    const count=perFile.get(chunk.source)||0;if(count>=2&&limit>2)continue;
    const lines=chunk.content.split("\n");
    let best=0,highest=-1;
    for(let i=0;i<lines.length;i++){
      const text=lines[i].normalize("NFKC").toLowerCase();
      const relevance=weighted.reduce((sum,[term,w])=>sum+(text.includes(term)?w:0),0)+names.filter(n=>text.includes(n)).length*3;
      if(relevance>highest){best=i;highest=relevance;}
    }
    const {start,content}=excerpt(lines,best,weighted,names);
    results.push({source:chunk.source,title:chunk.title,section:chunk.section,line:chunk.line+start,
      score:Math.round(score*10)/10,content});
    perFile.set(chunk.source,count+1);
  }
  return results;
}
function excerpt(lines,best,weighted,names){
  const max=2200;
  const line=lines[best];
  if(line.length>max){
    const text=line.normalize("NFKC").toLowerCase();
    const candidates=[...names,...weighted.slice().sort((a,b)=>b[1]-a[1]).map(([term])=>term)];
    const hit=candidates.map(term=>text.indexOf(term)).find(index=>index>=0)??0;
    const offset=Math.max(0,Math.min(hit-Math.floor(max/2),line.length-max));
    return {start:best,content:line.slice(offset,offset+max)};
  }
  let start=best,end=best+1,length=line.length;
  while(length<1400){
    const before=length;
    if(start>0&&length+lines[start-1].length+1<=max)length+=lines[--start].length+1;
    if(end<lines.length&&length+lines[end].length+1<=max)length+=lines[end++].length+1;
    if(length===before)break;
  }
  return {start,content:lines.slice(start,end).join("\n")};
}
export function knowledgeTool(root=defaultKnowledgeRoot){return createTool({
  id:"search_knowledge",
  description:"检索本地 RIIC 与 MAA 知识库。机制、排班、组合、布局、MAA 连接/执行/协议问题必须先调用；返回带来源的正文片段。",
  inputSchema:z.object({query:z.string().trim().min(1).max(200)}),
  execute:async({query})=>{
    try{return {results:await searchKnowledge(query,{root})};}
    catch(error){if(error.code==="ENOENT")return {results:[],error:"本机知识库 docs 目录未找到。"};throw error;}
  },
});}

