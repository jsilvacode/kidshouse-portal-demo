// Local-only diagnostics. No video or credentials are sent to the hosting server.
// Only the operator window that opened this page can pair with it.
export function localPreview({entry, viewer, channels, logout, title, template, finish}) {
  const source = window.opener;
  const allowed = [3,4,5,6,7,8,10];
  const pc = new RTCPeerConnection({iceServers: []});
  const cards = new Map();
  const events = new AbortController();
  const {signal} = events;
  let port, timer, expiry, paired = false;
  function close() {
    if (signal.aborted) return;
    clearInterval(timer);
    clearTimeout(expiry);
    events.abort();
    port?.postMessage({type:"stop"});
    port?.close();
    pc.close();
    for (const {video} of cards.values()) video.srcObject = null;
    cards.clear();
    finish();
  }
  const receive = ({data, origin, source: sender, ports}) => {
    if (paired || !source || sender !== source || !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(origin)
        || data !== "kh-local-v1" || ports.length !== 1) return;
    paired = true;
    port = ports[0];
    port.onmessage = async ({data}) => {
      try {
        if (data.type === "stop") return close();
        if (data.type === "candidate") return await pc.addIceCandidate(data.candidate);
        if (data.type !== "offer" || pc.remoteDescription || !Array.isArray(data.streams)
            || data.streams.length !== allowed.length) return close();
        for (const [i, {id, channel}] of data.streams.entries()) {
          if (channel !== allowed[i] || !id || cards.has(id)) return close();
          const card = template.content.firstElementChild.cloneNode(true);
          const video = card.querySelector("video");
          const label = "Cámara " + channel;
          card.querySelector("h2").textContent = label;
          video.setAttribute("aria-label", label);
          video.muted = true;
          video.disablePictureInPicture = true;
          video.controlsList?.add("nodownload");
          channels.append(card);
          cards.set(id, {video, badge:card.querySelector("span"), frames:0, updated:0});
        }
        await pc.setRemoteDescription({type:"offer", sdp:data.sdp});
        await pc.setLocalDescription(await pc.createAnswer());
        port.postMessage({type:"answer", sdp:pc.localDescription.sdp});
      } catch { close(); }
    };
    port.postMessage({type:"ready"});
  };
  pc.onicecandidate = e => {
    if (e.candidate) port.postMessage({type:"candidate",candidate:e.candidate.toJSON()});
  };
  pc.ontrack = ({track,streams}) => {
    const card = cards.get(streams[0]?.id);
    if (track.kind !== "video" || !card || card.video.srcObject) return close();
    const {video} = card;
    video.srcObject = new MediaStream([track]);
    const frame = () => {
      if (signal.aborted) return;
      card.updated = performance.now();
      card.frames++;
      video.requestVideoFrameCallback(frame);
    };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
    else video.ontimeupdate = () => { if (!video.paused) { card.frames++; card.updated = performance.now(); } };
    video.play().catch(()=>{card.badge.textContent="Pulsa reproducir";});
  };
  pc.onconnectionstatechange = () => {
    if (["failed","closed"].includes(pc.connectionState)) close();
  };
  entry.hidden = true;
  viewer.hidden = logout.hidden = false;
  title.textContent = "Prueba privada en este equipo";
  logout.textContent = "Terminar prueba";
  logout.addEventListener("click", e=>{e.stopImmediatePropagation();close();}, {capture:true,signal});
  window.addEventListener("message",receive,{signal});
  window.addEventListener("pagehide",close,{signal});
  timer = setInterval(()=>{
    if (!source || source.closed) return close();
    for (const {video, badge, frames, updated} of cards.values()) {
      const active = !video.paused && frames >= 2 && performance.now()-updated < 3500;
      badge.classList.toggle("playing",active);
      badge.textContent = active ? "En vivo" : video.paused ? "En pausa" : frames ? "Señal detenida" : "Conectando…";
    }
  }, 800);
  expiry = setTimeout(close,180000);
  setTimeout(()=>{ if (!pc.remoteDescription) close(); },20000);
}
