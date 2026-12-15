const api="/api/camaras";
const fmt=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",hourCycle:"h23",hour:"2-digit",minute:"2-digit"});
const clock=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"});
function element(tag,cls,text=""){
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  return node;
}
export function familyViewer(root,signal,initial,expired){
  const panel=element("article","channel kh-family");
  const options=element("div","kh-actions"),stage=element("div","kh-screen");
  const status=element("p","notice"),period=element("p","kh-period");
  const retry=element("button","text-action","Comprobar acceso");
  const confirm=element("button","button button-primary","Sí, seguir mirando");
  confirm.hidden=true;
  status.setAttribute("role","status");
  panel.append(status,period,options,stage,retry,confirm);
  stage.addEventListener("contextmenu",e=>e.preventDefault(),{signal});
  root.replaceChildren(panel);
  let state=initial,active,limit,refresh,stall,version=0;
  let paused=false,selectedChannel=null,decoder,needsPresence=false;
  let useVP8=!!(globalThis.VideoDecoder&&globalThis.EncodedVideoChunk);
  const current=id=>!signal.aborted&&!paused&&!document.hidden&&id===version;
  function clear(){
    version++;
    active?.abort();
    active=null;
    if(decoder?.state==="configured")decoder.close();
    decoder=null;
    clearTimeout(limit);
    clearTimeout(stall);
    clearTimeout(refresh);
    for(const canvas of stage.children)canvas.width=0;
    stage.replaceChildren();
    period.textContent="";
    for(const b of options.children)b.setAttribute("aria-pressed","false");
  }
  function ask(){
    clear();
    needsPresence=true;
    options.replaceChildren();
    status.textContent="¿Sigues mirando? Pausamos el video después de 15 minutos.";
    retry.hidden=true;
    confirm.hidden=false;
    confirm.disabled=false;
  }
  confirm.onclick=async()=>{
    if(paused||signal.aborted||confirm.disabled)return;
    confirm.disabled=true;
    const id=version;
    try{
      const response=await fetch(api+"?presencia",{method:"POST",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({viewId:state.viewId}),
        signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
      if(!current(id))return;
      if(response.status===401||response.status===403)return expired();
      if(!response.ok)throw Error();
      needsPresence=false;
      confirm.hidden=true;
      retry.hidden=false;
      update("",true);
    }catch{if(current(id)){status.textContent="No se pudo verificar tu sesión. Inténtalo de nuevo.";confirm.disabled=false;}}
  };
  function display(data,message){
    state=data;
    options.replaceChildren();
    for(const n of data.channels){
      const b=element("button","button button-primary","Cámara "+n);
      b.setAttribute("aria-pressed","false");
      b.onclick=()=>play(n);
      options.append(b);
    }
    status.textContent=message||(data.channels.length?"Elige una cámara para ver en vivo.":"No hay cámaras habilitadas para tu jornada en este momento.");
    retry.disabled=false;
  }
  async function update(message,resume=false){
    clear();
    if(!resume)selectedChannel=null;
    if(paused||document.hidden||signal.aborted)return;
    options.replaceChildren();
    status.textContent=message||"Comprobando acceso…";
    retry.disabled=true;
    const id=version;
    active=new AbortController();
    try{
      const res=await fetch(api,{signal:AbortSignal.any([active.signal,AbortSignal.timeout(10000)]),cache:"no-store"});
      if(!current(id))return;
      if(res.status===401)return expired();
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!current(id))return;
      if(data.mode!=="family"||data.viewId!==initial.viewId||data.until!==initial.until||data.now>=data.until)return expired();
      if(needsPresence)return ask();
      display(data,message);
      if(resume && selectedChannel!==null){
        if(data.channels.includes(selectedChannel)&&data.deadlines[selectedChannel]>data.now)play(selectedChannel);
        else selectedChannel=null;
      }
    }catch{
      if(current(id)){
        status.textContent="No se pudo comprobar tu jornada. Vuelve a intentarlo.";
        retry.disabled=false;
      }
    }
  }
  async function play(n){
    clear();
    if(paused||document.hidden||signal.aborted)return;
    selectedChannel=n;
    const id=version;
    const cutoff=()=>{if(current(id))update("Transmisión finalizada. Se cerró el acceso a esta cámara.");};
    const fail=reason=>{
      if(!current(id))return;
      clear();
      selectedChannel=null;
      if(reason==="busy"){status.textContent="Esta cámara está ocupada. Vuelve a intentarlo en unos segundos.";return;}
      status.textContent="No se pudo mantener la señal. Elige la cámara para reintentar."+(reason?" ("+reason+")":"");
    };
    active=new AbortController();
    const scope=active.signal;
    const resetStall=ms=>{clearTimeout(stall);stall=setTimeout(()=>fail("conexión"),ms);};
    resetStall(50000);
    const selected=options.children[state.channels.indexOf(n)];
    if(selected)selected.setAttribute("aria-pressed","true");
    status.textContent="Conectando con la cámara "+n+"…";
    const canvas=element("canvas","kh-live-picture");
    canvas.width=640;canvas.height=360;
    canvas.setAttribute("aria-label","Cámara "+n+" en vivo");
    const ctx=canvas.getContext("2d",{alpha:false});
    let deadline=Infinity,frames=0;
    const draw=(image,remaining)=>{
      if(!current(id)||performance.now()>=deadline)return;
      ctx.drawImage(image,0,0,640,360);
      const time=new Date(state.deadlines[n]-remaining);
      const stamp=clock.format(time);
      if(state.watermark){
        const mark=state.watermark+" · "+time.toLocaleDateString("es-CL",{timeZone:"America/Santiago"})+" · "+stamp;
        ctx.save();
        ctx.font="bold 17px sans-serif";
        ctx.textAlign="center";
        ctx.fillStyle="rgba(255,255,255,.76)";
        ctx.strokeStyle="rgba(0,0,0,.58)";
        ctx.lineWidth=3;
        for(const y of [44+Math.floor(time.getSeconds()/10)*36,340]){
          ctx.strokeText(mark,320,y,590);
          ctx.fillText(mark,320,y,590);
        }
        ctx.restore();
      }
      resetStall(12000);
      if(!frames++){
        stage.append(canvas);
        period.textContent="Acceso hasta las "+fmt.format(state.deadlines[n])+" · Hora de Chile";
      }
      status.textContent="Cámara "+n+" · En vivo · "+stamp;
    };
    let seq=0;
    const fallback=()=>{if(current(id)){useVP8=false;play(n);}};
    try{
      const res=await fetch(api+"?familia="+n,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(useVP8?{codec:"vp8"}:{}),cache:"no-store",signal:scope});
      if(!current(id))return;
      if(res.status===401)return expired();
      if(res.status===403)return cutoff();
      if(res.status===428)return ask();
      if(!res.ok)throw Error();
      const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending="";
      while(current(id)){
        const {value,done}=await reader.read();
        if(!current(id))return;
        if(done)throw Error();
        pending+=value;
        const lines=pending.split("\n");
        pending=lines.pop();
        for(const line of lines){
          if(!current(id))return;
          const packet=JSON.parse(line);
          if(packet.stop==="closed")return cutoff();
          if(packet.stop==="presence")return ask();
          if(packet.stop==="renew"){refresh=setTimeout(()=>{if(current(id))play(n);},150);return;}
          if(packet.stop)return fail(packet.stop);
          if(!Number.isFinite(packet.remaining))throw Error();
          const now=performance.now();
          // A server-relative duration also works on phones with a wrong wall clock.
          const target=now+packet.remaining;
          if(target<deadline){
            deadline=target;
            clearTimeout(limit);
            limit=setTimeout(cutoff,Math.max(0,deadline-now));
          }
          if(now>=deadline)return cutoff();
          if(!packet.frame)continue;
          const bytes=Uint8Array.from(atob(packet.frame),c=>c.charCodeAt(0));
          if(packet.codec==="vp8"){
            if(!packet.key&&(!seq||packet.sequence!==seq+1))continue;
            try{
              if(!decoder){
                decoder=new VideoDecoder({output:frame=>{
                  try{draw(frame,Math.max(0,deadline-performance.now()));}finally{frame.close();}
                },error:fallback});
                decoder.configure({codec:"vp8",codedWidth:640,codedHeight:360,optimizeForLatency:true});
              }
              if(decoder.decodeQueueSize>8)return fallback();
              seq=packet.sequence;
              decoder.decode(new EncodedVideoChunk({type:packet.key?"key":"delta",timestamp:seq*100000,data:bytes}));
            }catch{return fallback();}
            continue;
          }
          const image=await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}));
          try{draw(image,packet.remaining);}finally{image.close();}
        }
      }
    }catch{fail();}
  }
  retry.addEventListener("click",()=>update(),{signal});
  function pause(){
    if(paused||signal.aborted)return;
    paused=true;
    clear();
    confirm.hidden=true;
    options.replaceChildren();
    retry.disabled=true;
    status.textContent="Transmisión en pausa.";
  }
  function resume(){
    if(!paused||document.hidden||signal.aborted)return;
    paused=false;
    // Recheck the original session before reconnecting the last selected camera.
    refresh=setTimeout(()=>update("",true),250);
  }
  document.addEventListener("visibilitychange",()=>document.hidden?pause():resume(),{signal});
  window.addEventListener("blur",pause,{signal});
  window.addEventListener("focus",resume,{signal});
  signal.addEventListener("abort",clear,{once:true});
  display(state);
  if(document.hidden)pause();
}
