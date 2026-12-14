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
  status.setAttribute("role","status");
  panel.append(status,period,options,stage,retry);
  root.replaceChildren(panel);
  let state=initial,active,limit,refresh,stall,version=0;
  const current=id=>!signal.aborted&&id===version;
  function clear(){
    version++;
    active?.abort();
    clearTimeout(limit);
    clearTimeout(stall);
    clearTimeout(refresh);
    for(const canvas of stage.children)canvas.width=0;
    stage.replaceChildren();
    period.textContent="";
    for(const b of options.children)b.setAttribute("aria-pressed","false");
  }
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
  async function update(message){
    clear();
    options.replaceChildren();
    status.textContent=message||"Comprobando acceso…";
    retry.disabled=true;
    const id=version;
    try{
      const res=await fetch(api,{signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),cache:"no-store"});
      if(!current(id))return;
      if(res.status===401)return expired();
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!current(id))return;
      if(data.mode!=="family")return expired();
      display(data,message);
    }catch{
      if(current(id)){
        status.textContent="No se pudo comprobar tu jornada. Vuelve a intentarlo.";
        retry.disabled=false;
      }
    }
  }
  async function play(n){
    clear();
    if(document.hidden||signal.aborted)return;
    const id=version;
    const cutoff=()=>{if(current(id))update("Transmisión finalizada. Se cerró el acceso a esta cámara.");};
    const fail=reason=>{
      if(!current(id))return;
      clear();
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
    try{
      const res=await fetch(api+"?familia="+n,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}",cache:"no-store",signal:scope});
      if(!current(id))return;
      if(res.status===401)return expired();
      if(res.status===403)return cutoff();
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
          const image=await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}));
          try{
            if(!current(id))return;
            if(performance.now()>=deadline)return cutoff();
            ctx.drawImage(image,0,0);
          }finally{image.close();}
          resetStall(12000);
          if(!frames++){
            stage.append(canvas);
            period.textContent="Acceso hasta las "+fmt.format(state.deadlines[n])+" · Hora de Chile";
          }
          const stamp=clock.format(state.deadlines[n]-packet.remaining);
          status.textContent="Cámara "+n+" · En vivo · "+stamp;
        }
      }
    }catch{fail();}
  }
  retry.addEventListener("click",()=>update(),{signal});
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden){clear();options.replaceChildren();status.textContent="Transmisión en pausa.";}
    else update();
  },{signal});
  signal.addEventListener("abort",clear,{once:true});
  display(state);
}
