import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {searchProject} from "./project-search.mjs";

test("project search finds source with line numbers and excludes env secrets",async()=>{const root=await mkdtemp(path.join(tmpdir(),"riic-project-"));try{await mkdir(path.join(root,"apps","arknights"),{recursive:true});await writeFile(path.join(root,"apps","arknights","planner.ts"),"export const plannerReady = true;\n");await writeFile(path.join(root,".env.local"),"PLANNER_SECRET=plannerReady\n");const result=await searchProject("plannerReady",{root});assert.match(result.matches,/planner\.ts:1:/);assert.doesNotMatch(result.matches,/\.env/);}finally{await rm(root,{recursive:true,force:true});}});
