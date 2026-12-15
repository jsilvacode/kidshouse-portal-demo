import {familyViewer} from "./familias.js";
import {dashboard} from "./home.js";
const byId = id => document.getElementById(id);
const entry = byId("entry");
const message = byId("message");
const login = byId("login");
const fallback = byId("fallback");
const logout = byId("logout");
const viewer = byId("viewer");
const channels = byId("channels");
const api = "/api/camaras";
let current;
let expiry;
let library;

function loadPlayer() {
  if (!library) {
    library = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/hls.js";
      script.onload = () => resolve(window.Hls);
      script.onerror = reject;
      document.head.append(script);
    }).catch(error => { library = null; throw error; });
  }
  return library;
}

function stop() {
  current?.abort();
  clearTimeout(expiry);
  channels.replaceChildren();
  byId("kh-panel").replaceChildren();
  byId("kh-nav").hidden = byId("kh-panel").hidden = true;
  byId("kh-home").hidden = byId("kh-day").hidden = byId("kh-who").hidden = true;
  byId("kh-who").textContent = "";
  byId("title").textContent = "Cámaras en vivo";
  byId("kh-date").textContent = "";
  byId("kh-today").replaceChildren();
  byId("kh-news").textContent = "";
  for(const label of document.querySelectorAll("[data-total]")) label.textContent="—";
  channels.hidden = false;
  viewer.hidden = logout.hidden = true;
  entry.hidden = false;
}

function notice(text) {
  message.hidden = !text;
  message.textContent = text;
}

function signIn(text) {
  stop();
  notice(text);
  login.hidden = false;
  fallback.hidden = true;
}

async function connect(card, number, signal) {
  const video = card.querySelector("video");
  const status = card.querySelector("span");
  const retry = card.querySelector("button");
  let player;
  let last = 0;
  const show = (text, playing = false) => {
    status.textContent = text;
    status.classList.toggle("playing", playing);
  };
  const reset = () => {
    player?.destroy();
    player = null;
    video.removeAttribute("src");
    video.load();
  };
  const failed = () => {
    if (signal.aborted || !retry.hidden) return;
    retry.hidden = false;
    reset();
    show("Sin señal");
  };
  const start = async () => {
    retry.hidden = true;
    show("Conectando…");
    try {
      const result = await fetch(api + "?channel=" + number, { signal });
      if (signal.aborted) return;
      if (result.status === 401) return signIn("La sesión terminó. Vuelve a ingresar.");
      if (!result.ok) return failed();
      const { playlist } = await result.json();
      if (signal.aborted) return;
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = playlist;
      } else {
        const Hls = await loadPlayer();
        if (signal.aborted) return;
        if (!Hls.isSupported()) return show("Navegador incompatible");
        player = new Hls({ enableWorker: false, backBufferLength: 4, maxBufferLength: 10 });
        player.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) failed(); });
        player.loadSource(playlist);
        player.attachMedia(video);
      }
      video.play().catch(error => {
        if (error.name === "NotAllowedError") show("Pulsa reproducir");
      });
    } catch { failed(); }
  };
  retry.addEventListener("click", start, { signal });
  video.addEventListener("error", failed, { signal });
  video.addEventListener("timeupdate", () => {
    if (!retry.hidden || video.paused || video.readyState < 2) return;
    const progress = video.currentTime > last;
    last = video.currentTime;
    const live = video.seekable.length && video.seekable.end(video.seekable.length - 1) - last < 20;
    if (progress) show(live ? "En vivo" : "Reproduciendo", live);
  }, { signal });
  for (const event of ["pause", "waiting", "stalled", "seeking"]) {
    video.addEventListener(event, () => {
      if (retry.hidden) show(video.paused ? "En pausa" : "Cargando…");
    }, { signal });
  }
  video.addEventListener("ended", failed, { signal });
  signal.addEventListener("abort", reset, { once: true });
  await start();
}

function watch(state) {
  const {channels:allowed,until,mode,username}=state;
  stop();
  current = new AbortController();
  entry.hidden = true;
  viewer.hidden = logout.hidden = false;
  if(mode!=="operator")byId("title").focus();
  const ended=()=>signIn(mode==="family"?"Tu sesión terminó. Si tienes una jornada activa, vuelve a ingresar.":"La sesión terminó. Vuelve a ingresar.");
  expiry = setTimeout(ended, Math.max(0, until - (state.now??Date.now())));
  if(mode==="family"){
    familyViewer(channels,current.signal,state,ended);
    return;
  }
  if (mode === "operator") {
    const signal = current.signal;
    const frame = document.createElement("iframe");
    frame.title = "Cámaras en vivo";
    frame.allowFullscreen = true;
    frame.src = "/monitor.html";
    frame.height = "850";
    const expired = () => signIn("La sesión terminó. Vuelve a ingresar.");
    window.addEventListener("message", event => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
      if (event.data?.expired) return expired();
      if (event.data?.scroll) frame.scrollIntoView({block:"start"});
      const h = event.data?.height;
      if (Number.isInteger(h) && h > 0 && h < 12000) frame.height = String(h);
    },{signal});
    const live = byId("kh-live"), admin = byId("kh-admin"), panel = byId("kh-panel");
    const home=byId("kh-home"),start=byId("kh-start");
    let page;
    function choose(target,title) {
      page?.abort();
      page=new AbortController();
      channels.replaceChildren();
      panel.replaceChildren();
      byId("title").textContent=title;
      for(const btn of [start,live,admin])btn.setAttribute("aria-pressed",String(target===btn));
      home.hidden=byId("kh-day").hidden=target!==start;
      panel.hidden=target!==admin;
      channels.hidden=target!==live;
      window.scrollTo({top:0,behavior:"instant"});
      byId("title").focus({preventScroll:true});
      return AbortSignal.any([page.signal,signal]);
    }
    function goHome(){
      const displayName=username==="criquelme"?"Cindy":username;
      const scope=choose(start,"¡Hola, ");
      const name=document.createElement("span");
      name.textContent=displayName+"!";
      byId("title").append(name);
      byId("kh-feed-count").textContent=allowed.length+" cámaras del jardín";
      dashboard(home,scope,expired);
    }
    function showCameras(){
      if(!channels.hidden)return;
      choose(live,"Cámaras en vivo");
      channels.append(frame);
    }
    async function showAdmin(section){
      if(!panel.hidden)return;
      const scope=choose(admin,"Administración");
      panel.textContent="Cargando administración…";
      try {
        const {management}=await import("/management.js");
        if(!scope.aborted)await management(panel,scope,expired,username,section);
      } catch { if(!scope.aborted)panel.textContent="No pudimos abrir la administración. Vuelve a Inicio e inténtalo otra vez."; }
    }
    start.addEventListener("click",goHome,{signal});
    document.querySelector(".brand").addEventListener("click",event=>{event.preventDefault();goHome();},{signal});
    live.addEventListener("click",showCameras,{signal});
    byId("open-monitor").addEventListener("click",showCameras,{signal});
    admin.addEventListener("click",()=>showAdmin("journeys"),{signal});
    for(const button of home.querySelectorAll("[data-section]")) {
      button.addEventListener("click",()=>showAdmin(button.dataset.section),{signal});
    }
    byId("kh-who").textContent=username==="criquelme"?"CR":"JS";
    byId("kh-who").title=username+" · Admin";
    byId("kh-nav").hidden=byId("kh-who").hidden=false;
    goHome();
    const verify = async () => {
      try {
        const res = await fetch(api, {cache:"no-store",signal:AbortSignal.timeout(10000)});
        const state = await res.json();
        if (!signal.aborted && res.ok && (!state.channels?.length || state.username !== username)) expired();
      } catch { /* a transient network error does not imply logout */ }
    };
    const timer = setInterval(verify,60000);
    signal.addEventListener("abort",()=>clearInterval(timer),{once:true});
    window.addEventListener("focus",verify,{signal});
    return;
  }
  for (const number of allowed) {
    const card = byId("channel").content.firstElementChild.cloneNode(true);
    const title = "Cámara " + number;
    card.querySelector("h2").textContent = title;
    card.querySelector("video").setAttribute("aria-label", title);
    channels.append(card);
    connect(card, number, current.signal);
  }
}

async function check() {
  stop();
  login.hidden = fallback.hidden = true;
  notice("Consultando disponibilidad…");
  try {
    const result = await fetch(api, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (result.status===401)return signIn("La sesión terminó. Vuelve a ingresar.");
    if (!result.ok) throw Error();
    const state = await result.json();
    if (state.mode==="family" || state.channels?.length) return watch(state);
    if (state.configured) return signIn("");
    notice("No pudimos abrir el acceso. Inténtalo nuevamente.");
  } catch {
    notice("No pudimos consultar el servicio de cámaras. Vuelve a intentarlo en unos minutos.");
  }
  fallback.hidden = false;
}

const post = (query, body) => fetch(api + query, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  signal: AbortSignal.timeout(30000)
});

const factor=byId("factor"),otp=login.elements.otp;
let setup,setupTimer;
function resetLogin(){
  clearTimeout(setupTimer);
  setup=undefined;
  login.reset();
  otp.disabled=true;
  otp.required=false;
  factor.hidden=true;
  byId("setup-key").textContent="";
  login.elements.username.readOnly=login.elements.password.readOnly=false;
  login.querySelector('[type="submit"]').textContent="Ingresar";
}
byId("cancel-factor").onclick=()=>{resetLogin();notice("");};
window.addEventListener("pagehide",resetLogin);
login.addEventListener("submit", async event => {
  event.preventDefault();
  const button = login.querySelector('[type="submit"]');
  button.disabled = true;
  byId("cancel-factor").disabled=true;
  try {
    const result = await post("", {...Object.fromEntries(new FormData(login)),setup});
    if(result.status===202){
      const challenge=await result.json();
      setup=challenge.setup;
      factor.hidden=false;
      byId("setup-guide").hidden=!setup;
      byId("setup-key").textContent=challenge.seed||"";
      otp.disabled=false;
      otp.required=true;
      login.elements.username.readOnly=login.elements.password.readOnly=true;
      button.textContent="Verificar e ingresar";
      notice(setup?"Configura la verificación en dos pasos en los próximos cinco minutos.":"Ingresa tu código de seis dígitos.");
      otp.focus();
      setupTimer=setTimeout(()=>{resetLogin();notice("La verificación venció. Vuelve a ingresar.");},300000);
      return;
    }
    if (result.ok){resetLogin();return watch(await result.json());}
    if(result.status===401&&!factor.hidden){
      otp.value="";otp.focus();
      return notice("Código inválido o ya utilizado. Prueba con el siguiente código.");
    }
    resetLogin();
    if (result.status===409) {
      const {reason}=await result.json();
      return notice(reason==="session_active"
        ?"Ya tienes una sesión abierta. Cierra sesión en el otro navegador o dispositivo, o espera a que termine."
        :"Hubo otro intento de ingreso. Vuelve a intentarlo.");
    }
    if (result.status===403 && (await result.json()).reason==="outside_schedule")
      return notice("No tienes una jornada activa. Puedes ingresar cuando comience tu horario de cámaras.");
    notice(result.status === 429 ? "Demasiados intentos. Vuelve a intentarlo en diez minutos." : result.status === 401 ? "Revisa el usuario y la contraseña del portal." : "Ingreso no disponible. Inténtalo más tarde.");
  } catch { notice("No se pudo iniciar sesión. Comprueba tu conexión."); }
  finally {button.disabled=false;byId("cancel-factor").disabled=false;}
});

logout.addEventListener("click", async () => {
  stop();
  login.hidden = true;
  notice("Cerrando sesión…");
  try {
    if (!(await post("?logout", {})).ok) throw Error();
    signIn("Sesión cerrada.");
  } catch {
    notice("No se pudo cerrar la sesión. Vuelve a intentarlo.");
    logout.hidden = false;
  }
});
byId("retry").addEventListener("click", check);
window.addEventListener("pagehide", stop);
window.addEventListener("pageshow", event => { if (event.persisted) check(); });

if (location.hash === "#prueba-local" && window.opener && location.origin === "https://www.kidshouse.cl") {
  history.replaceState(null, "", location.pathname);
  const finish = () => {
    byId("title").textContent = "Cámaras";
    logout.textContent = "Cerrar sesión";
    stop();
    fallback.hidden = false;
    notice("Prueba local finalizada. Para repetirla, vuelve a la ventana de verificación.");
  };
  try {
    const { localPreview } = await import("/prueba-local.js");
    localPreview({entry,viewer,channels,logout,title:byId("title"),template:byId("channel"),finish});
  } catch { finish(); }
} else check();
