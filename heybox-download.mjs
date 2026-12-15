import {get} from "node:https";
import {lookup} from "node:dns";
import {BlockList,isIP} from "node:net";
import {createGunzip} from "node:zlib";

const limit=16*1024*1024;
const blocked=new BlockList();
for(const cidr of ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8",
  "169.254.0.0/16","172.16.0.0/12","192.0.0.0/24","192.0.2.0/24",
  "192.88.99.0/24","192.168.0.0/16","198.18.0.0/15","198.51.100.0/24",
  "203.0.113.0/24","224.0.0.0/4","240.0.0.0/4"]){
  const [address,prefix]=cidr.split("/");
  blocked.addSubnet(address,Number(prefix));
}

// Resolve inside the TLS connection so only the inspected address is used.
export function publicLookup(host,options,done,resolve=lookup){
  resolve(host,{family:4},(error,ip)=>{
    if(error||isIP(ip)!==4||blocked.check(ip))return done(Error("无法访问该地址"));
    done(null,ip,4);
  });
}
export async function downloadHeybox(value,request=get){
  const url=typeof value==="string"&&value.length<=8192&&URL.parse(value);
  if(!url||url.protocol!=="https:"||url.username||url.password||url.port||
     !url.hostname.includes(".")||isIP(url.hostname)||url.hostname.startsWith("["))
    throw Error("请使用公网 HTTPS 导出直链，或下载后选择 JSON 文件。");
  let response;
  try{
    response=await new Promise((resolve,reject)=>{
      request(url,{family:4,lookup:publicLookup,agent:false,signal:AbortSignal.timeout(15000),
        headers:{Accept:"application/json","Accept-Encoding":"gzip"}},resolve).on("error",reject);
    });
    if(response.statusCode!==200||Number(response.headers["content-length"])>limit)throw Error();
    const parts=[];
    let size=0;
    let stream=response;
    if(response.headers["content-encoding"]==="gzip"){
      stream=createGunzip();
      response.on("error",error=>stream.destroy(error));
      response.pipe(stream);
    }
    for await(const part of stream){
      size+=part.length;
      if(size>limit)throw Error();
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8").replace(/^\uFEFF/,""));
  }catch{
    throw Error("未取得有效 JSON。请检查链接是否过期、需要登录或跳转，也可下载后选择文件（最大 16 MB）。");
  }finally{response?.destroy();}
}
