const zone="America/Santiago";
const dateFormat=new Intl.DateTimeFormat("es-CL",{timeZone:zone,weekday:"long",day:"numeric",month:"long"});
const weekday=new Intl.DateTimeFormat("en-US",{timeZone:zone,weekday:"short"});
const hour=new Intl.DateTimeFormat("es-CL",{timeZone:zone,hourCycle:"h23",hour:"2-digit",minute:"2-digit"});
const days=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const localDate=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"});

export function todaySchedule(journeys,now) {
  const day=days.indexOf(weekday.format(now))+1;
  const clock=hour.format(now);
  const date=localDate.format(now);
  return journeys.filter(j=>j.days.includes(day) && (!j.startsOn || j.startsOn<=date) && (!j.endsOn || date<=j.endsOn))
    .sort((a,b)=>a.start.localeCompare(b.start)||a.end.localeCompare(b.end)).map(j=>({
    ...j, phase:clock<j.start?"Próxima":clock<j.end?"En curso":"Finalizada"
  }));
}

export function dashboard(root,signal,expired) {
  const date=document.getElementById("kh-date");
  const refresh=root.querySelector("#kh-update");
  const list=root.querySelector("#kh-today");
  const message=root.querySelector("#kh-news");
  let records;
  function showToday() {
    const now=new Date();
    const text=dateFormat.format(now);
    date.textContent=text.charAt(0).toUpperCase()+text.slice(1);
    if(!records)return;
    const today=todaySchedule(records.journeys,now);
    list.replaceChildren();
    const closure=records.closures?.find(c=>c.date===localDate.format(now));
    if(closure){list.textContent=closure.name+" · Sin acceso familiar hoy.";return;}
    if(!today.length){
      list.textContent=records.journeys.length?"Hoy no hay jornadas programadas.":"Aún no hay jornadas creadas.";
      return;
    }
    for(const item of today) {
      const row=document.createElement("li");
      const name=document.createElement("strong"),range=document.createElement("span"),phase=document.createElement("span");
      name.textContent=item.name;
      range.textContent=item.start+" – "+item.end;
      phase.textContent=item.phase;
      phase.className=item.phase==="En curso"?"kh-active":"";
      row.append(range,name,phase);
      list.append(row);
    }
  }
  async function update(){
    if(refresh.disabled || signal.aborted)return;
    refresh.disabled=true;
    message.textContent="Actualizando…";
    try {
      const r=await fetch("/api/camaras?resumen",{signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),cache:"no-store"});
      if(signal.aborted)return;
      if(r.status===401)return expired();
      if(!r.ok)throw Error();
      const data=await r.json();
      if(signal.aborted)return;
      records=data;
      for(const label of root.querySelectorAll("[data-total]"))label.textContent=String(data.totals[label.dataset.total]);
      showToday();
      message.textContent="";
    } catch {
      if(!signal.aborted)message.textContent="No se pudo actualizar el resumen. Inténtalo de nuevo.";
    } finally {if(!signal.aborted)refresh.disabled=false;}
  }
  refresh.disabled=false;
  refresh.addEventListener("click",update,{signal});
  const clock=setInterval(showToday,30000);
  signal.addEventListener("abort",()=>clearInterval(clock),{once:true});
  showToday();
  update();
}
