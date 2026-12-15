import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {authorize,inventory,streamAccess,getAddress,FAMILY} from "./hik.mjs";

const site="https://www.kidshouse.cl";
const width=640,height=360;
let executable;
async function source(config,channel){
  if(!FAMILY.includes(channel))throw Error();
  const auth=await authorize(config);
  const cameras=await inventory(auth,config.deviceSerial);
  const {appToken,streamAreaDomain}=await streamAccess(auth);
  const domain=new URL(streamAreaDomain.includes("://")?streamAreaDomain:"https://"+streamAreaDomain);
  if(domain.protocol!=="https:"||domain.port||domain.username||domain.password||
    !/^[a-z0-9-]+\.(ezvizlife|hikcentralconnect|hik-connect|hikvision)\.com$/.test(domain.hostname))throw Error();
  const url=new URL(await getAddress(auth,config.deviceSerial,cameras,channel,config.code,1));
  if(url.protocol!=="ezopen:"||![".live",".hd.live"].some(s=>url.pathname.endsWith("/"+channel+s)))throw Error();
  if(!url.username)url.username=config.code;
  return {appToken,url:url.href,domain:domain.origin};
}
// No browser profile, cookies or recording from the user's device. A new, isolated
// process renders just the requested substream with the pinned local SDK.
export async function openCamera(config,channel,signal){
  let browser,stage="bundle";
  const close=async()=>{if(browser){const target=browser;browser=null;await target.close();}};
  try{
    const [{default:chromium},{default:puppeteer}]=await Promise.all([import("@sparticuz/chromium"),import("puppeteer-core")]);
    stage="provider";
    const input=await source(config,channel);
    signal.throwIfAborted();
    stage="browser";
    executable??=chromium.executablePath().catch(e=>{executable=null;throw e;});
    browser=await puppeteer.launch({executablePath:await executable,args:chromium.args,pipe:true,headless:"shell",
      defaultViewport:{width,height},timeout:15000,protocolTimeout:23000,handleSIGINT:false,handleSIGHUP:false,handleSIGTERM:false,
      env:Object.fromEntries(["PATH","HOME","LD_LIBRARY_PATH","FONTCONFIG_PATH","TMPDIR","TZ"].map(k=>[k,process.env[k]]).filter(([,v])=>v))});
    signal.throwIfAborted();
    signal.addEventListener("abort",()=>close().catch(()=>{}),{once:true});
    const page=await browser.newPage();
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    stage="sdk";
    const providers=["ezvizlife.com","hikcentralconnect.com","hik-connect.com","hikvision.com"];
    const origins=providers.flatMap(d=>["https://*."+d+":*","wss://*."+d+":*"]).join(" ");
    const csp="default-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src 'self' blob:; media-src blob:; img-src data: blob: 'self'; style-src 'unsafe-inline'; font-src data:; connect-src 'self' blob: "+origins;
    page.on("request",async r=>{
      try{
        const u=new URL(r.url());
        if(u.origin===site && u.pathname==="/relay-player"){
          await r.respond({status:200,contentType:"text/html",headers:{"Content-Security-Policy":csp},
            body:'<!doctype html><style>body{margin:0;background:black}canvas{width:100%!important;height:100%!important}</style><div id="feed"></div><script src="/ezuikit.js"></script>'});
        }else if(u.origin===site && (u.pathname==="/ezuikit.js"||/^\/ezuikit_static\/[a-zA-Z0-9._/-]+$/.test(u.pathname))&&!u.pathname.includes("..")){
          const body=await readFile(join(process.cwd(),"node_modules/ezuikit-js",u.pathname));
          await r.respond({status:200,body,contentType:u.pathname.endsWith(".wasm")?"application/wasm":"application/javascript"});
        }else if(u.protocol==="blob:"||u.protocol==="data:"||u.protocol==="https:"&&providers.some(d=>u.hostname.endsWith("."+d)))await r.continue();
        else await r.abort();
      }catch{await r.abort().catch(()=>{});}
    });
    await page.goto(site+"/relay-player",{timeout:12000});
    stage="frame";
    await page.evaluate(({url,domain,appToken})=>new Promise((resolve,reject)=>{
      const Player=window.EZUIKit.EZUIKitPlayer;
      const timer=setTimeout(()=>reject(Error()),20000);
      const player=new Player({id:"feed",url,env:{domain},accessToken:appToken,staticPath:location.origin+"/ezuikit_static",
        template:"simple",language:"en",width:640,height:360,audio:false,handleError:()=>reject(Error())});
      player.eventEmitter.on(Player.EVENTS.firstFrameDisplay,()=>{
        try{
          // Only copy video pixels. Never relay the SDK controls, diagnostics or page.
          const [track]=document.querySelector("#feed canvas").captureStream(10).getVideoTracks();
          const reader=new MediaStreamTrackProcessor({track}).readable.getReader();
          const canvas=document.createElement("canvas");
          canvas.width=640;canvas.height=360;
          const ctx=canvas.getContext("2d",{alpha:false});
          let encoder,sequence=0,broken=false,pending;
          function encode(){
            if(!encoder){
              encoder=new VideoEncoder({output:chunk=>{
                const bytes=new Uint8Array(chunk.byteLength);
                chunk.copyTo(bytes);
                let raw="";
                for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
                pending?.({frame:btoa(raw),key:chunk.type==="key",sequence});
              },error:()=>pending?.(null)});
              encoder.configure({codec:"vp8",width,height,framerate:10,bitrate:300000,latencyMode:"realtime"});
            }
            const frame=new VideoFrame(canvas,{timestamp:sequence*100000});
            try{
              return new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>resolve(null),1200);
                pending=result=>{clearTimeout(timer);resolve(result);};
                try{encoder.encode(frame,{keyFrame:sequence++%10===0});}
                catch(e){clearTimeout(timer);reject(e);}
              });
            }finally{frame.close();}
          }
          window.nextImage=async(video,jpeg)=>{
            const {value}=await reader.read();
            try{ctx.drawImage(value,0,0,640,360);}finally{value.close();}
            let packet=null;
            if(video&&!broken){
              try{packet=await encode();}catch{}
              if(!packet){broken=true;if(encoder?.state==="configured")encoder.close();}
            }
            return {video:packet,jpeg:jpeg||!packet?canvas.toDataURL("image/jpeg",.50).split(",")[1]:null};
          };
          clearTimeout(timer);
          resolve(true);
        }catch{reject(Error());}
      });
    }),input);
    return {close,frame:async(video=false,jpeg=true)=>{
      const result=await page.evaluate((v,j)=>window.nextImage(v,j),video,jpeg);
      if(result.jpeg)result.jpeg=Buffer.from(result.jpeg,"base64");
      return result;
    }};
  }catch{
    await close().catch(()=>{});
    throw Object.assign(Error("Relay unavailable"),{stage});
  }
}
