const titles={journeys:"Jornadas",courses:"Cursos y permisos",students:"Estudiantes",parents:"Apoderados",users:"Usuarios",closures:"Calendario",activity:"Actividad",profile:"Mi clave"};
const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const dateText=date=>date.split("-").reverse().join("/");
const labels={journeys:"jornada",courses:"curso",students:"estudiante",parents:"apoderado",users:"usuario"};
const days=["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"];
const channels=[3,4,5,6,7,8,10];
const scheduleIds=course=>course?.journeyIds??(course?[course.journeyId]:[]);
const period=j=>j.startsOn?"Del "+j.startsOn.split("-").reverse().join("/")+" al "+j.endsOn.split("-").reverse().join("/"):"";
const slot=j=>j.start+" – "+j.end+" · "+j.name;
const el=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
function button(text,action,cls="text-action") {
  const node=el("button",text,cls);
  node.type="button";
  node.addEventListener("click",action);
  return node;
}
function field(form,title,key,value="",type="text",choices=null){
  const label=el("label",title,"field");
  const input=el(choices?"select":"input");
  if(choices){
    input.add(new Option("Selecciona una opción",""));
    for(const o of choices)input.add(new Option(o.name,o.id));
  }else{
    input.type=type;
    input.maxLength=type==="email"?180:type==="password"?128:100;
  }
  input.name=key;
  input.required=true;
  input.value=value;
  label.append(input);
  form.append(label);
  return input;
}
function checks(form,title,key,items,selected=[]){
  const box=el("fieldset");
  if(key==="journeyIds")box.className="kh-options";
  box.append(el("legend",title));
  for(const [id,label] of items){
    const wrapper=el("label"),input=el("input");
    input.type="checkbox";
    input.name=key;
    input.value=id;
    input.checked=selected.includes(id);
    wrapper.append(input,document.createTextNode(label));
    box.append(wrapper);
  }
  form.append(box);
}
export async function management(root,signal,expired,username,section="journeys"){
  let state,tab=section,busy=false;
  const nav=el("nav",undefined,"kh-tabs"),content=el("div",undefined,"kh-content");
  const feedback=el("div","","kh-feedback"),stamp=el("small");
  feedback.setAttribute("role","status");
  const message=text=>{if(!signal.aborted)feedback.textContent=text;};
  const api=async(path="plan",body)=>{
    const res=await fetch("/api/camaras?"+path,{method:body?"POST":"GET",cache:"no-store",
      headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,
      signal:AbortSignal.any([signal,AbortSignal.timeout(14000)])});
    if(signal.aborted)throw Error();
    if(res.status===401 && path!=="password")expired();
    if(!res.ok)throw Error(res.status===409?"Otra persona cambió los datos. Actualiza antes de editar.":
      res.status===422?"Revisa los datos. No se admiten duplicados ni eliminar registros que están en uso.":
      path==="password"?"Comprueba la clave actual y usa una nueva de al menos 14 caracteres.":"No se pudo consultar el servidor.");
    return res.json();
  };
  const update=async()=>{
    if(busy||signal.aborted)return;
    busy=true;
    try {
      const next=await api();
      if(signal.aborted)return;
      // Mantener la jornada de cada estudiante al editar cursos antiguos.
      for(const s of next.data.students){
        s.journeyId??=next.data.courses.find(c=>c.id===s.courseId)?.journeyId;
      }
      state=next;
      render();
      message("");
    } catch {message("No se pudieron cargar los registros. Pulsa Actualizar.");}
    finally{busy=false;}
  };
  const save=async (data,activate)=>{
    if(busy||signal.aborted)return;
    busy=true;
    message("Guardando…");
    try {
      const next=await api("plan",{revision:state.revision,data,activate});
      if(signal.aborted)return;
      state=next;
      render();
      message("Cambios guardados.");
    } catch(e){message(e.name==="Error"?e.message:"No se pudo confirmar el cambio. Actualiza para comprobarlo.");}
    finally{busy=false;}
  };
  const lookup=(type,id)=>state.data[type].find(item=>item.id===id)?.name||"Sin asignar";
  function description(item) {
    switch(tab){
      case "journeys":return [item.start+" – "+item.end,item.days.join()==="1,2,3,4,5"?"Lunes a viernes":item.days.map(n=>days[n-1]).join(", "),period(item)].filter(Boolean).join(" · ");
      case "courses":return item.channels.length?"Cámaras "+item.channels.join(", "):"Sin cámaras asignadas";
      case "students":return lookup("courses",item.courseId)+" · "+lookup("journeys",item.journeyId)+(item.blocked?" · Acceso suspendido":item.absent?.includes(today())?" · Ausente hoy":"");
      case "parents":return item.email+" · "+(item.studentIds.map(id=>lookup("students",id)).join(", ")||"Sin estudiantes");
      case "users":return lookup("parents",item.parentId)+(item.paused?" · Suspendido":state.enabled?.includes(item.id)?" · Habilitado según matrícula":" · Sin clave");
    }
  }
  function profile(form){
    form.append(el("h3","Cambiar mi contraseña"),el("p","La nueva clave cerrará tus sesiones en todos los equipos."));
    const current=field(form,"Clave actual","current","","password");
    current.autocomplete="current-password";
    const next=field(form,"Nueva clave · mínimo 14 caracteres","next","","password");
    const confirm=field(form,"Repite la nueva clave","repeat","","password");
    for(const input of [next,confirm]){input.minLength=14;input.autocomplete="new-password";}
    form.append(el("button","Cambiar contraseña","button button-primary"));
    form.onsubmit=async e=>{
      e.preventDefault();
      if(busy)return;
      if(next.value!==confirm.value)return message("Las nuevas claves no coinciden.");
      busy=true;
      try {
        await api("password",{current:current.value,next:next.value});
        if(!signal.aborted)expired();
      }catch(e){message(e.message);}
      finally{busy=false;form.reset();}
    };
  }
  function calendar(form,data){
    form.append(el("h3","Feriados y cierres"),el("p","Estas fechas bloquean las cámaras de todas las familias durante el día completo en Chile."));
    const when=field(form,"Fecha","date",today(),"date");
    const reason=field(form,"Motivo","name","Feriado");
    form.append(el("button","Agregar cierre","button button-primary"));
    const list=el("div",undefined,"kh-list");
    content.append(list);
    list.append(el("h3","Fechas sin acceso"));
    const current=data.closures??[];
    if(!current.length)list.append(el("p","Sin cierres registrados."));
    form.onsubmit=e=>{
      e.preventDefault();
      if(current.some(c=>c.date===when.value))return message("Esta fecha ya está bloqueada.");
      if(when.value===today()&&!confirm("¿Cerrar hoy el acceso de todas las familias?"))return;
      save({...data,closures:[...current,{date:when.value,name:reason.value}]});
    };
    for(const c of current){
      const box=el("article");
      box.append(el("strong",dateText(c.date)+" · "+c.name),button("Quitar cierre",()=>{
        if(confirm("¿Quitar el cierre del "+dateText(c.date)+"?"))save({...data,closures:current.filter(i=>i.date!==c.date)});
      }));
      list.append(box);
    }
  }
  async function activity(form){
    form.classList.add("kh-wide");
    form.append(el("h3","Actividad reciente"),el("small","Últimos 150 registros de hasta 30 días · Hora de Chile. Cada renovación de video genera un tramo."));
    const list=el("div",undefined,"kh-list");
    form.append(list);
    const events={login:"Ingreso",plan:"Actualización de registros",revoke:"Cierre remoto",watch:"Video familiar",monitor:"Monitor administrativo"};
    try{
      const result=await api("activity");
      if(!result.events.length)list.append(el("p","Aún no se registran accesos."));
      for(const r of result.events){
        const box=el("article");
        const time=new Date(r.atStart??r.at).toLocaleString("es-CL",{timeZone:"America/Santiago"});
        box.append(el("strong",r.actor+" · "+events[r.event]),el("small",[time,r.target,r.channel?"Cámara "+r.channel:null,
          r.channels?"Cámaras "+r.channels.join(", "):null,r.seconds!=null?r.seconds+" s":null].filter(Boolean).join(" · ")));
        list.append(box);
      }
    }catch{list.textContent="No se pudo consultar el registro de actividad.";}
  }
  function render(row=null){
    if(signal.aborted || !state)return;
    const data=state.data;
    nav.querySelectorAll("[data-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tab===tab)));
    stamp.textContent=state.by?"Última edición de "+state.by+" · "+new Date(state.at).toLocaleString("es-CL",{timeZone:"America/Santiago"}):"Configuración compartida · Hora de Chile";
    const form=el("form",undefined,"kh-editor");
    content.replaceChildren(form);
    if(tab==="profile")return profile(form);
    if(tab==="closures")return calendar(form,data);
    if(tab==="activity")return void activity(form);
    const list=el("div",undefined,"kh-list");
    content.append(list);
    const items=data[tab];
    const plural=titles[tab];
    list.append(el("h3",plural+" ("+(items.length+(tab==="users"?state.admins.length:0))+")"));
    if(tab==="users")for(const admin of state.admins){
      const item=el("article");
      item.append(el("strong",admin+(admin===username?" · Tú":"")),el("small","Administración global · 7 cámaras"));
      list.append(item);
    }
    if(!items.length && tab!=="users")list.append(el("p","Todavía no hay registros."));
    for(const item of items){
      const box=el("article"),actions=el("div",undefined,"kh-actions");
      const edit=button("Editar",()=>{if(!busy){message("");render(item);content.querySelector("input")?.focus();}});
      const remove=button("Eliminar",()=>{
        if(busy)return;
        const ok=button("Confirmar eliminación",()=>save({...data,[tab]:items.filter(i=>i.id!==item.id)}));
        actions.replaceChildren(ok,button("Cancelar",()=>render(row)));
      });
      actions.append(edit,remove);
      if(tab==="users"&&state.enabled.includes(item.id)){
        actions.append(button("Cerrar sesión",async()=>{
          if(busy||!confirm("¿Cerrar la sesión de "+item.name+"? Podrá volver a ingresar durante su jornada."))return;
          busy=true;
          try{await api("revoke",{id:item.id});message("Sesión revocada. El visor se detendrá en la próxima comprobación.");}
          catch(e){message(e.message);}finally{busy=false;}
        }));
      }
      if(tab==="students"){
        const date=today(),absent=item.absent??[],missing=absent.includes(date);
        actions.append(button(missing?"Restablecer hoy":"Ausente hoy",()=>{
          if(busy||!confirm((missing?"¿Restablecer el acceso de hoy por la matrícula de ":"¿Bloquear por hoy las cámaras asociadas a ")+item.name+"?"))return;
          const dates=missing?absent.filter(d=>d!==date):[...absent,date];
          save({...data,students:items.map(s=>s.id===item.id?{...s,absent:dates}:s)});
        }));
      }
      box.append(el("strong",item.name));
      if(tab==="courses"){
        const slots=el("ul",undefined,"kh-slots");
        for(const j of data.journeys.filter(j=>scheduleIds(item).includes(j.id))){
          slots.append(el("li",slot(j)));
        }
        box.append(slots);
      }
      if(tab==="parents" || tab==="users"){
        const parent=tab==="parents"?item:data.parents.find(p=>p.id===item.parentId);
        const slots=el("ul",undefined,"kh-slots");
        for(const s of data.students.filter(s=>parent?.studentIds.includes(s.id))){
          const c=data.courses.find(c=>c.id===s.courseId);
          const j=data.journeys.find(j=>j.id===(s.journeyId??c?.journeyId));
          if(!j||!c)continue;
          slots.append(el("li",[s.name,slot(j),j.days.map(d=>days[d-1]).join(" "),period(j),
            c.channels.length?"Cámaras "+c.channels.join(", "):"Sin cámaras asignadas"].filter(Boolean).join(" · ")));
        }
        if(slots.childElementCount)box.append(slots);
      }
      box.append(el("small",description(item)),actions);
      list.append(box);
    }
    const required={courses:"journeys",students:"courses",users:"parents"}[tab];
    if(required && !data[required].length){
      form.append(el("h3","Antes de continuar"),el("p","Primero debes completar la sección "+titles[required]+"."),
        button("Ir a "+titles[required],()=>{tab=required;render();}));
      return;
    }
    form.append(el("h3",(row?"Editar ":"Agregar ")+labels[tab]));
    const name=field(form,tab==="users"?"Nombre de usuario":"Nombre","name",row?.name);
    if(tab==="journeys"){
      const times=el("div",undefined,"kh-pair");
      field(times,"Hora de inicio","start",row?.start,"time");
      field(times,"Hora de término","end",row?.end,"time");
      form.append(times);
      checks(form,"Días de la semana","days",days.map((d,i)=>[i+1,d]),row?.days??[1,2,3,4,5]);
      const dates=el("div",undefined,"kh-pair");
      field(dates,"Desde","startsOn",row?.startsOn,"date").required=false;
      field(dates,"Hasta","endsOn",row?.endsOn,"date").required=false;
      form.append(dates,el("small","Hora de Santiago de Chile. Deja ambas fechas en blanco para una jornada permanente."));
    }
    if(tab==="courses"){
      checks(form,"Jornadas del curso","journeyIds",data.journeys.map(j=>[j.id,slot(j)]),scheduleIds(row));
      checks(form,"Cámaras permitidas para el curso","channels",channels.map(n=>[n,"Cámara "+n]),row?.channels??channels);
      form.append(el("small","Los apoderados solo verán estas cámaras durante la jornada de cada estudiante."));
    }
    if(tab==="students"){
      checks(form,"Acceso por matrícula","blocked",[[1,"Suspender hasta reactivar"]],row?.blocked?[1]:[]);
      const dates=new Set(row?.absent??[]);
      const date=field(form,"Día de ausencia","absenceDate",today(),"date");
      date.required=false;
      const absences=el("div",undefined,"kh-actions");
      const showDates=()=>absences.replaceChildren(...[...dates].sort().map(d=>button(dateText(d)+" · Quitar",()=>{dates.delete(d);showDates();})));
      form.append(button("Añadir día sin acceso",()=>{if(date.value&&date.checkValidity()){dates.add(date.value);showDates();}}),absences,
        el("small","Guarda los cambios para aplicar las ausencias. Los demás estudiantes conservan su horario."));
      form.absenceDays=dates;
      showDates();
      const course=field(form,"Curso o grupo","courseId",row?.courseId,"text",data.courses);
      const journey=field(form,"Jornada","journeyId","","text",[]);
      const hint=el("small");
      form.append(hint);
      const showPeriod=()=>{hint.textContent=period(data.journeys.find(j=>j.id===journey.value)??{});};
      function populate(){
        const ids=scheduleIds(data.courses.find(c=>c.id===course.value));
        journey.disabled=!ids.length;
        journey.replaceChildren(new Option(ids.length?"Selecciona una jornada":"Selecciona primero el grupo",""));
        for(const j of data.journeys.filter(j=>ids.includes(j.id)))journey.add(new Option(slot(j),j.id));
        journey.value=ids.length===1?ids[0]:course.value===row?.courseId?row.journeyId:"";
        showPeriod();
      }
      course.addEventListener("change",populate);
      journey.addEventListener("change",showPeriod);
      populate();
    }
    if(tab==="parents"){
      field(form,"Correo electrónico","email",row?.email,"email");
      if(data.students.length)checks(form,"Estudiantes vinculados","studentIds",data.students.map(s=>[s.id,s.name+" · "+lookup("courses",s.courseId)]),row?.studentIds);
    }
    if(tab==="users"){
      name.maxLength=48;
      name.pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,47}";
      field(form,"Apoderado","parentId",row?.parentId,"text",data.parents.filter(p=>!items.some(u=>u.parentId===p.id && u.id!==row?.id)).map(p=>({id:p.id,name:p.name+" · "+p.email})));
      checks(form,"Estado","paused",[[1,"Suspendido"]],row?.paused?[1]:[]);
      for(const [key,label] of [["newKey","Clave familiar"],["confirmKey","Repite la clave"]]){
        const input=field(form,label,key,"","password");
        input.minLength=14;
        input.autocomplete="new-password";
        input.required=false;
      }
      form.append(el("small","Usa 14 caracteres o más para habilitar la cuenta o cambiar la clave. Deja ambos campos vacíos para conservar el acceso actual. Al cambiar de usuario o apoderado se requiere una nueva clave."));
    }
    const actions=el("div",undefined,"kh-actions");
    actions.append(el("button",row?"Guardar cambios":"Guardar","button button-primary"));
    if(row)actions.append(button("Cancelar",()=>{if(!busy){render();message("");}}));
    form.append(actions);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      const fd=new FormData(form);
      const item={...Object.fromEntries(fd),id:row?.id??crypto.randomUUID()};
      if(tab==="parents")item.studentIds=fd.getAll("studentIds");
      if(tab==="students"){
        item.blocked=fd.has("blocked");
        item.absent=[...form.absenceDays];
        delete item.absenceDate;
      }
      let activate;
      if(tab==="users"){
        item.paused=fd.has("paused");
        const {newKey,confirmKey}=item;
        delete item.newKey;
        delete item.confirmKey;
        if(newKey!==confirmKey)return message("Las claves no coinciden.");
        if(newKey){
          if(newKey.trim().length<14)return message("La clave debe tener al menos 14 caracteres.");
          activate={id:item.id,password:newKey};
        }else if(row&&state.enabled?.includes(row.id)&&(item.name.toLowerCase()!==row.name||item.parentId!==row.parentId)){
          return message("Asigna una nueva clave para cambiar el usuario o el apoderado.");
        }
      }
      if(tab==="journeys"){
        item.days=fd.getAll("days").map(Number);
        if(!item.days.length||item.end<=item.start)return message("Selecciona los días y una hora de término posterior al inicio.");
        if(!item.startsOn && !item.endsOn){delete item.startsOn;delete item.endsOn;}
        else if(!item.startsOn || !item.endsOn || item.endsOn<item.startsOn)return message("Completa ambas fechas en orden o deja las dos en blanco.");
      }
      if(tab==="courses"){
        item.channels=fd.getAll("channels").map(Number);
        item.journeyIds=fd.getAll("journeyIds");
        if(!item.journeyIds.length)return message("Selecciona al menos una jornada para el curso.");
        if(data.students.some(s=>s.courseId===item.id && !item.journeyIds.includes(s.journeyId))){
          return message("Hay estudiantes inscritos en una jornada que quitaste. Cambia su inscripción primero.");
        }
      }
      save({...data,[tab]:row?items.map(i=>i.id===row.id?item:i):[...items,item]},activate);
    });
  }
  for(const [key,title] of Object.entries(titles)){
    const b=button(title,()=>{if(!busy){tab=key;message("");render();}},"");
    b.dataset.tab=key;
    nav.append(b);
  }
  const header=el("div",undefined,"kh-sync");
  header.append(stamp,button("Actualizar",update));
  root.replaceChildren(nav,header,feedback,content);
  await update();
}
