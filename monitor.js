// This player is exclusively for the authenticated operator. No audio, recordings or browser storage.
if (window === parent || parent.location.origin !== location.origin || parent.location.pathname !== "/camaras") {
  throw Error("Abre el portal de cámaras");
}
const channels = document.getElementById("channels");
const cards = new Map();
let running = true, pending, sdk;
const signalParent = data => parent.postMessage(data, location.origin);
new ResizeObserver(()=>signalParent({height:channels.offsetHeight})).observe(channels);
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
const release = card => {
  clearTimeout(card.timer);
  try { card.player?.destroy()?.catch?.(()=>{}); } catch { /* already stopped */ }
  card.player = null;
  card.slot.replaceChildren();
};
function finish() {
  running = false;
  for (const card of cards.values()) {
    card.generation++;
    release(card);
  }
}
window.addEventListener("pagehide",finish);
function status(card,message,live=false) {
  card.label.textContent = message;
  card.label.classList.toggle("playing", live);
  card.retry.hidden = message !== "Sin señal";
}
function loadSdk() {
  if(!sdk) sdk = new Promise((resolve,reject)=>{
    // The vendor's diagnostic messages may include stream addresses.
    for (const level of ["log","warn","error","info","debug","trace","table","dir"]) console[level]=()=>{};
    const script=document.createElement("script");
    script.src="/ezuikit.js";
    script.onload=()=>resolve(window.EZUIKit.EZUIKitPlayer);
    script.onerror=reject;
    document.head.append(script);
  }).catch(e=>{sdk=null;throw e;});
  return sdk;
}
async function requestSources() {
  const res=await fetch("/api/camaras?video",{
    method:"POST",headers:{"Content-Type":"application/json"},body:"{}",
    cache:"no-store",signal:AbortSignal.timeout(30000)
  });
  if (res.status===401) {finish();signalParent({expired:true});}
  if (!res.ok) throw Error("Unavailable");
  return res.json();
}

async function start(card,request,delayMs=0) {
  if (!running) return;
  const gen=++card.generation;
  const active=()=>running && card.generation===gen;
  release(card);
  status(card,"Conectando…");
  const failed=()=>{
    if(!active())return;
    card.generation++;
    release(card);
    status(card,"Sin señal");
    card.timer=setTimeout(()=>retry(card),Math.min(60000,5000*2**Math.min(4,card.failures++)));
  };
  try {
    const [Player,{appToken,domain,sources,watermark}]=await Promise.all([loadSdk(),request]);
    if(!active())return;
    if(delayMs) await delay(delayMs);
    if(!active())return;
    card.viewer=watermark;
    const source=sources.find(s=>s.channel===card.channel);
    if(!source)return failed();
    const mount=document.createElement("div");
    mount.id="feed-"+card.channel+"-"+gen;
    card.slot.append(mount);
    const width=Math.max(240,card.slot.clientWidth);
    const player=new Player({
      id:mount.id, url:source.url, env:{domain}, accessToken:appToken,
      staticPath:location.origin+"/ezuikit_static", template:"simple", language:"en",
      width,height:Math.round(width*9/16),audio:false,handleError:()=>queueMicrotask(failed)
    });
    card.player=player;
    card.timer=setTimeout(failed,30000);
    player.eventEmitter.on(Player.EVENTS.firstFrameDisplay,()=>{
      if(!active())return;
      clearTimeout(card.timer);
      card.failures=0;
      if (card.slot.clientWidth) player.resize(card.slot.clientWidth,card.slot.clientHeight);
      status(card,"En vivo",true);
      let previous, changed=Date.now();
      async function monitor() {
        if(!active())return;
        try {
          const now=await Promise.race([player.getOSDTime(),delay(3000)]);
          if(!active())return;
          if (now) {
            const time=JSON.stringify(now);
            if (time!==previous) changed=Date.now();
            previous=time;
            if(Date.now()-changed>20000 && !document.hidden)return failed();
          }
        } catch { /* some devices do not report a clock */ }
        if(active())card.timer=setTimeout(monitor,5000);
      }
      card.timer=setTimeout(monitor,5000);
    });
    player.eventEmitter.on(Player.EVENTS.stop,failed);
  } catch { failed(); }
}
function retry(card) {
  if(!running)return;
  if(!pending) pending=requestSources().finally(()=>{pending=null;});
  start(card,pending);
}
for(const channel of [3,4,5,6,7,8,10]) {
  const el=document.querySelector("#feed").content.firstElementChild.cloneNode(true);
  const card={channel,label:el.querySelector("span"),slot:el.querySelector(".picture"),
    retry:el.querySelector(".retry"),generation:0,failures:0};
  el.querySelector("h2").textContent="Cámara "+channel;
  card.retry.addEventListener("click",()=>retry(card));
  const expand=el.querySelector(".zoom-feed");
  expand.addEventListener("click",async()=>{
    if (el.classList.contains("solo")) {
      el.classList.remove("solo");
      channels.classList.remove("single");
      expand.textContent="Ampliar";
      return;
    }
    if(document.fullscreenElement) return document.exitFullscreen();
    if(el.requestFullscreen) {
      try { await el.requestFullscreen(); return; } catch { /* browser without fullscreen */ }
    }
    const solo=el.classList.toggle("solo");
    expand.textContent=solo?"Ver todas":"Ampliar";
    channels.classList.toggle("single",solo);
    if(solo) signalParent({scroll:true});
  });
  el.addEventListener("fullscreenchange",()=>{expand.textContent=document.fullscreenElement?"Reducir":"Ampliar";});
  new ResizeObserver(()=>{
    const {clientWidth:w,clientHeight:h}=card.slot;
    if(running && card.player && w>0 && h>0)card.player.resize(w,h);
  }).observe(card.slot);
  channels.append(el);
  cards.set(channel,card);
}
window.addEventListener("offline",()=>{for(const card of cards.values())status(card,"Sin señal");});
window.addEventListener("online",()=>{for(const card of cards.values())retry(card);});
const watermarkClock=new Intl.DateTimeFormat("es-CL",{timeZone:"America/Santiago",dateStyle:"short",timeStyle:"medium"});
const marks=setInterval(()=>{
  for(const c of cards.values())if(c.viewer)c.slot.dataset.mark=c.viewer+" · "+watermarkClock.format(new Date());
},1000);
window.addEventListener("pagehide",()=>clearInterval(marks));
channels.addEventListener("contextmenu",e=>e.preventDefault());
const first=requestSources();
let index=0;
for(const card of cards.values())start(card,first,800*index++);
