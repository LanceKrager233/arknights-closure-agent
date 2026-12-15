import test from "node:test";
import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {gzipSync} from "node:zlib";
import {downloadHeybox,publicLookup} from "./heybox-download.mjs";

test("download accepts public HTTPS JSON without redirecting or forwarding credentials",async()=>{
  const link="https://example.org/export?signature=demo";
  const request=(url,opts,receive)=>{
    assert.equal(url.href,link);
    assert.equal(opts.lookup,publicLookup);
    assert.equal(opts.agent,false);
    assert.equal(opts.headers.Cookie,undefined);
    const response=Readable.from([gzipSync('\uFEFF{"info":{"uid":"123"}}')]);
    receive(Object.assign(response,{headers:{"content-encoding":"gzip"},statusCode:200}));
    return response;
  };
  assert.deepEqual(await downloadHeybox(link,request),{info:{uid:"123"}});
  for(const statusCode of [302,401,404,200]){
    await assert.rejects(downloadHeybox(link,(_url,_opts,receive)=>{
      const r=Readable.from([Buffer.from("<html>login</html>")]);
      receive(Object.assign(r,{statusCode,headers:{location:"https://example.org/login"}}));
      return r;
    }),e=>/JSON/.test(e.message)&&!e.message.includes("signature"));
  }
});
test("invalid destinations and non-public DNS answers are rejected before connecting",async()=>{
  for(const url of ["http://example.org","https://127.0.0.1","https://user:pass@example.org","https://[::1]","https://example.org:8443/","file:///tmp/test"]){
    await assert.rejects(downloadHeybox(url,()=>assert.fail("network call")),/HTTPS/);
  }
  for(const ip of ["0.0.0.0","127.0.0.1","169.254.169.254","10.0.0.1","172.16.0.1","192.168.0.2","::1","100.64.0.1","8.8.8.8"]){
    publicLookup("example.org",{},(error,address)=>{
      if(ip==="8.8.8.8")assert.equal(address,ip);
      else assert.ok(error);
    },(_host,_opts,done)=>done(null,ip));
  }
});
