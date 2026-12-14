import {createHash,randomBytes} from "node:crypto";
import {wrap,unwrap} from "./accounts.mjs";
import {FAMILY} from "./hik.mjs";
import {emptyPlan,validatePlan} from "./planning.mjs";

const zone="America/Santiago";
const format=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
  hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const hash=value=>createHash("sha256").update(value).digest("base64url");
const nonce=()=>randomBytes(32).toString("base64url");
const minute=value=>Number(value.slice(0,2))*60+Number(value.slice(3));
export function permissions(data,user,now=Date.now()){
  const parent=user&&!user.paused&&data.parents.find(p=>p.id===user.parentId);
  const grants=new Map();
  if(!parent)return grants;
  const parts=Object.fromEntries(format.formatToParts(now).map(p=>[p.type,p.value]));
  const date=[parts.year,parts.month,parts.day].join("-");
  const day=new Date(date+"T12:00Z").getUTCDay()||7;
  const time=+parts.hour*60 + +parts.minute;
  for(const student of data.students){
    if(!parent.studentIds.includes(student.id))continue;
    const course=data.courses.find(c=>c.id===student.courseId);
    if(!course)continue;
    const id=student.journeyId??course.journeyId;
    if(!(course.journeyIds??[course.journeyId]).includes(id))continue;
    const j=data.journeys.find(row=>row.id===id);
    if(!j || !j.days.includes(day) || (j.startsOn && date<j.startsOn) || (j.endsOn && date>j.endsOn)
        || time<minute(j.start) || time>=minute(j.end))continue;
    const end=now-now%60000+(minute(j.end)-time)*60000;
    for(const n of course.channels)if(FAMILY.includes(n))grants.set(n,Math.max(grants.get(n)||0,end));
  }
  return grants;
}

// The encrypted record contains credentials. Only the five public plan lists leave this module.
export function familyStore({db,seal,open,sessionKey,reply,setCookie,request,session}){
  async function read(){
    const row=await db.plan();
    if(!row)throw Error("Unavailable");
    const raw=row.revision===0?emptyPlan():open(":plan:"+row.revision,row.settings.sealed);
    if(!raw)throw Error("Invalid record");
    const {privateAccounts=[],planRevision=row.revision,...data}=raw;
    return {row,data,accounts:privateAccounts,revision:planRevision};
  }
  function view(s){
    return {data:s.data,revision:s.revision,by:s.row.modified_by,at:s.row.modified_at,
      enabled:s.accounts.map(a=>a.id)};
  }
  async function write(s,admin){
    const next=s.row.revision+1;
    s.revision=next;
    const sealed=seal(":plan:"+next,{...s.data,privateAccounts:s.accounts,planRevision:s.revision});
    if(sealed.length>690000)throw Error("Full");
    const saved=await db.plan({settings:{sealed},modified_by:admin},s.row.revision);
    if(saved)s.row=saved;
    return !!saved;
  }
  async function save(admin,admins){
    const {revision,data,activate}=request.body??{};
    if(!Number.isSafeInteger(revision)||revision<0)return reply(400);
    let clean;
    try{clean=validatePlan(data);}catch{return reply(422);}
    const s=await read();
    if(s.revision!==revision)return reply(409);
    // A changed account identity requires a fresh credential. Suspension invalidates all sessions.
    s.accounts=s.accounts.filter(a=>{
      const user=clean.users.find(u=>u.id===a.id);
      const before=s.data.users.find(u=>u.id===a.id);
      if(!before||!user||user.name!==before.name||user.parentId!==before.parentId)return false;
      if(user.paused&&!before.paused)a.epoch=nonce();
      delete a.login;
      return a.id!==activate?.id;
    });
    if(activate!==undefined){
      const user=clean.users.find(u=>u.id===activate?.id);
      if(!user||typeof activate.password!=="string"||activate.password.trim().length<14||activate.password.length>128)return reply(422);
      const credential=await wrap("family:"+user.id,db.pepper+activate.password,Buffer.from(admin.key,"base64url"));
      s.accounts.push({id:user.id,credential});
    }
    s.data=clean;
    if(!await write(s,admin.username))return reply(409);
    return reply(200,{...view(s),admins});
  }
  async function runtime(account){
    const id=hash(account.id);
    const binding=hash(account.credential+":"+(account.epoch||""));
    const row=await db.runtime(id);
    const revision=row?.revision??-1;
    const value=row?open(":runtime:"+id+":"+revision,row.sealed):{binding};
    if(!value)throw Error("Invalid session record");
    return {id,revision,data:value.binding===binding?value:{binding}};
  }
  async function persist(record){
    const {id,revision,data}=record;
    const sealed=seal(":runtime:"+id+":"+(revision+1),data);
    const saved=await db.runtime(id,{sealed},revision);
    if(saved)record.revision=saved.revision;
    return !!saved;
  }
  async function login(name,password){
    if(typeof name!=="string"||!name.match(/^[a-z0-9][a-z0-9._-]{2,47}$/)||typeof password!=="string"||!password||password.length>128)return reply(401);
    const s=await read();
    const user=s.data.users.find(u=>!u.paused&&u.name===name);
    const account=user&&s.accounts.find(a=>a.id===user.id);
    if(!account)return reply(401);
    const record=await runtime(account),attempt=record.data;
    const now=Date.now();
    if(!attempt.since||now-attempt.since>=600000){attempt.since=now;attempt.tries=0;}
    if(++attempt.tries>10||!await persist(record))return reply(429);
    const secret=await unwrap("family:"+user.id,db.pepper+password,account.credential);
    if(!secret)return reply(401);
    const ticket={kind:"family",id:user.id,token:nonce(),until:Date.now()+3600000};
    attempt.tries=0;
    attempt.login={hash:hash(ticket.token),relay:sessionKey(ticket,secret.toString("base64url"))};
    if(!await persist(record))return reply(409);
    setCookie(ticket);
    return reply(200,status(user,ticket,s.data));
  }
  function status(user,ticket,data){
    const now=Date.now(),allowed=permissions(data,user,now);
    return {configured:true,mode:"family",until:ticket.until,now,channels:[...allowed.keys()],
      deadlines:Object.fromEntries([...allowed].map(([n,t])=>[n,Math.min(t,ticket.until)]))};
  }
  async function lookup(){
    if(session?.kind!=="family"||session.until<=Date.now())return null;
    const s=await read();
    const user=s.data.users.find(u=>u.id===session.id&&!u.paused);
    const account=user&&s.accounts.find(a=>a.id===user.id);
    const record=account&&await runtime(account);
    const login=record?.data.login;
    if(!login||login.hash!==hash(session.token)||session.until<=Date.now())return null;
    return {s,user,record,login,...status(user,session,s.data)};
  }
  async function handle(method,query,send){
    const current=await lookup();
    if(method==="POST" && query.has("logout")){
      if(current){
        delete current.record.data.login;
        if(!await persist(current.record))return reply(409);
      }
      setCookie(null);
      return reply(200);
    }
    if(!current)return reply(401);
    if(method==="GET"&&!query.size)return reply(200,status(current.user,session,current.s.data));
    if(method!=="POST"||query.size!==1||!query.has("familia"))return reply(403);
    const channel=FAMILY.find(n=>String(n)===query.get("familia"));
    if(!channel||!current.deadlines[channel])return reply(403);
    const lease=nonce();
    current.login.lease=lease;
    if(!await persist(current.record))return reply(409);
    if(Date.now()>=current.deadlines[channel])return reply(403);
    const refresh=async()=>{
      const next=await lookup();
      return next?.login.lease===lease?next.deadlines[channel]||0:0;
    };
    return send(channel,current.deadlines[channel],current.login.relay,refresh);
  }
  return {login,handle,read,view,save};
}
