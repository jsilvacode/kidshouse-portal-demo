import {setTimeout as wait} from "node:timers/promises";
import {once} from "node:events";

// One bounded relay response. Never enqueue a frame after the server deadline, even if
// the browser is asleep or a provider call or a database refresh is still pending.
export async function transmit(res,{channel,until,refresh,open,disconnect,checkAt=Infinity,stats}){
  if(disconnect?.aborted||res.destroyed||res.writableEnded)return;
  const control=new AbortController(),signal=control.signal;
  let camera,deadline,renew,bytes=0;
  const started=Date.now();
  // Stagger renewals so subscribers do not all reconnect together.
  const maxBytes=3250000+Math.floor(Math.random()*640000);
  const send=value=>{
    const line=JSON.stringify(value)+"\n";
    bytes+=line.length;
    return res.write(line);
  };
  function close(reason){
    if(signal.aborted)return;
    disconnect?.removeEventListener("abort",stop);
    res.off("close",stop);
    control.abort();
    clearTimeout(deadline);
    clearTimeout(renew);
    if(!res.destroyed && !res.writableEnded){
      if(reason)send({stop:reason});
      res.end();
    }
  }
  function arm(){
    clearTimeout(deadline);
    if(Date.now()>=until)return close("closed");
    if(Date.now()>=checkAt)return close("presence");
    deadline=setTimeout(()=>close(checkAt<until?"presence":"closed"),Math.min(until,checkAt)-Date.now());
  }
  async function check(){
    try{
      const expires=await refresh();
      if(signal.aborted)return;
      until=Math.min(until,expires);
      arm();
      if(!signal.aborted)renew=setTimeout(check,4000);
    }catch{close("offline");}
  }
  res.setHeader("Content-Type","application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control","private, no-store, no-transform");
  function stop(){close();}
  res.once("close",stop);
  disconnect?.addEventListener("abort",stop,{once:true});
  arm();
  if(signal.aborted)return;
  send({channel,remaining:until-Date.now()});
  renew=setTimeout(check,4000);
  const limit=setTimeout(()=>close("renew"),92000+Math.floor(Math.random()*18000));
  try{
    camera=await open(signal);
    while(!signal.aborted){
      if(Date.now()>=until)return close("closed");
      if(Date.now()>=checkAt)return close("presence");
      const frame=await camera.frame();
      if(signal.aborted)return;
      if(Date.now()>=until)return close("closed");
      if(Date.now()>=checkAt)return close("presence");
      const jpeg=Buffer.isBuffer(frame);
      if(jpeg&&(frame.length<100||frame.length>350000||frame[0]!==255||frame[1]!==216))throw Error();
      if(!jpeg&&(!Number.isSafeInteger(frame.sequence)||typeof frame.frame!=="string"||frame.frame.length>500000))throw Error();
      const packet=jpeg?{frame:frame.toString("base64")}:{codec:"vp8",key:frame.key,sequence:frame.sequence,frame:frame.frame};
      if(bytes+packet.frame.length>maxBytes)return close("renew");
      if(stats)stats.first??=Date.now();
      if(!send({...packet,remaining:until-Date.now()}))await once(res,"drain",{signal});
      if(jpeg)await wait(310,undefined,{signal});
    }
  }catch(e){
    if(!signal.aborted){
      const stage=["sdk","provider","frame","browser","bundle","busy"].includes(e.stage)?e.stage:"offline";
      console.warn("Relay unavailable",stage,Date.now()-started);
      close(stage);
    }
  }finally{
    clearTimeout(limit);
    close();
    await camera?.close().catch(()=>{});
  }
}
