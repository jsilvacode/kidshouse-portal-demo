import {createHash,randomBytes} from "node:crypto";
import {wrap,unwrap} from "./accounts.mjs";
import {FAMILY} from "./hik.mjs";
import {emptyPlan,validatePlan} from "./planning.mjs";
import {summerClosures,chileDate} from "./calendar.mjs";

const zone="America/Santiago";
const familySessionMs=60*60*1000;
const format=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
  hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const hash=value=>createHash("sha256").update(value).digest("base64url");
const nonce=()=>randomBytes(32).toString("base64url");
const minute=value=>Number(value.slice(0,2))*60+Number(value.slice(3));
function dailyGrants(data,user,now){
  const parent=user&&!user.paused&&data.parents.find(p=>p.id===user.parentId);
  const windows=[];
  if(!parent)return windows;
  const parts=Object.fromEntries(format.formatToParts(now).map(p=>[p.type,p.value]));
  const date=[parts.year,parts.month,parts.day].join("-");
  if((data.closures??summerClosures).some(c=>c.date===date))return windows;
  const day=new Date(date+"T12:00Z").getUTCDay()||7;
  const time=+parts.hour*60 + +parts.minute;
  const dayStart=now-now%60000-time*60000;
  for(const student of data.students){
    if(!parent.studentIds.includes(student.id)||student.blocked||student.absent?.includes(date))continue;
    const course=data.courses.find(c=>c.id===student.courseId);
    if(!course)continue;
    const id=student.journeyId??course.journeyId;
    if(!(course.journeyIds??[course.journeyId]).includes(id))continue;
    const j=data.journeys.find(row=>row.id===id);
    if(!j || !j.days.includes(day) || (j.startsOn && date<j.startsOn) || (j.endsOn && date>j.endsOn)
        || time>=minute(j.end))continue;
    const channels=course.channels.filter(n=>FAMILY.includes(n));
    if(channels.length)windows.push({channels,start:dayStart+minute(j.start)*60000,end:dayStart+minute(j.end)*60000});
  }
  return windows;
}

// The first end time closes the entire session, even if another child is
// covered for longer. Include shorter shifts that start after this login.
function accessWindow(data,user,now){
  const active=new Set();
  let until=Infinity;
  for(const {start,end,channels} of dailyGrants(data,user,now)){
    until=Math.min(until,end);
    if(start<=now)for(const n of channels)active.add(n);
  }
  return {until:active.size?until:0,channels:FAMILY.filter(n=>active.has(n))};
}
export function permissions(data,user,now=Date.now()){
  const {until,channels}=accessWindow(data,user,now);
  return new Map(channels.map(n=>[n,until]));
}

export function sessionEnd(data,user,now=Date.now()){
  // Computed once at sign-in. Polling and stream renewals never move this limit.
  return Math.min(now+familySessionMs,accessWindow(data,user,now).until);
}

// Invalidate only affected families when an administrator changes an entitlement.
function enrollmentScope(data,today){
  const courses=new Map(data.courses.map(c=>[c.id,c]));
  const journeys=new Map(data.journeys.map(j=>[j.id,j]));
  const students=new Map(data.students.map(s=>{
    const course=courses.get(s.courseId);
    const j=journeys.get(s.journeyId??course?.journeyId);
    return [s.id,hash(JSON.stringify([s.id,s.courseId,course?.channels,j?.id,j?.start,j?.end,j?.days,j?.startsOn,j?.endsOn,
      !!s.blocked,!!s.absent?.includes(today)]))];
  }));
  return new Map(data.parents.map(p=>[p.id,hash(JSON.stringify(p.studentIds.map(i=>students.get(i)).sort()))]));
}

// The encrypted record contains credentials. Only the five public plan lists leave this module.
export function familyStore({db,seal,open,sessionKey,reply,setCookie,request,session,audit=async()=>{}}){
  async function read(){
    const row=await db.plan();
    if(!row)throw Error("Unavailable");
    const raw=row.revision===0?emptyPlan():open(":plan:"+row.revision,row.settings.sealed);
    if(!raw)throw Error("Invalid record");
    const {privateAccounts=[],planRevision=row.revision,...data}=raw;
    data.closures??=structuredClone(summerClosures);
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
    const today=chileDate();
    const prior=enrollmentScope(s.data,today),next=enrollmentScope(clean,today);
    const changedToday=s.data.closures.some(c=>c.date===today)!==clean.closures.some(c=>c.date===today);
    s.accounts=s.accounts.filter(a=>{
      const user=clean.users.find(u=>u.id===a.id);
      const before=s.data.users.find(u=>u.id===a.id);
      if(!before||!user||user.name!==before.name||user.parentId!==before.parentId)return false;
      if(changedToday||(user.paused&&!before.paused)||prior.get(user.parentId)!==next.get(user.parentId))a.epoch=nonce();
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
    await audit({actor:admin.username,event:"plan"});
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
  async function revoke(admin,id){
    const s=await read(),account=s.accounts.find(a=>a.id===id);
    if(!account)return reply(404);
    const record=await runtime(account);
    delete record.data.login;
    if(!await persist(record))return reply(409);
    await audit({actor:admin.username,event:"revoke",target:s.data.users.find(u=>u.id===id)?.name});
    return reply(200,{ok:true});
  }
  async function login(name,password){
    if(typeof name!=="string"||!name.match(/^[a-z0-9][a-z0-9._-]{2,47}$/)||typeof password!=="string"||!password||password.length>128)return reply(401);
    const s=await read();
    const user=s.data.users.find(u=>!u.paused&&u.name===name);
    const account=user&&s.accounts.find(a=>a.id===user.id);
    if(!account)return reply(401);
    const now=Date.now();
    // Count attempts atomically even when two devices submit at once.
    let record;
    for(let i=0;i<3;i++){
      const candidate=await runtime(account),attempt=candidate.data;
      if(!attempt.since||now-attempt.since>=600000){attempt.since=now;attempt.tries=0;}
      if(++attempt.tries>10)return reply(429);
      if(await persist(candidate)){record=candidate;break;}
    }
    if(!record)return reply(409,{reason:"retry"});
    const secret=await unwrap("family:"+user.id,db.pepper+password,account.credential);
    if(!secret)return reply(401);
    const until=sessionEnd(s.data,user,now);
    if(!until||Date.now()>=until)return reply(403,{reason:"outside_schedule"});
    const ticket={kind:"family",id:user.id,token:nonce(),until};
    // Never replace a live login. Only the winner of the revision check gets a cookie.
    for(let i=0;i<3;i++){
      if(record.data.login?.expiresAt>Date.now())return reply(409,{reason:"session_active"});
      if(Date.now()>=until)return reply(403,{reason:"outside_schedule"});
      record.data.tries=0;
      record.data.login={hash:hash(ticket.token),expiresAt:until,relay:sessionKey(ticket,secret.toString("base64url"))};
      if(await persist(record)){
        if(Date.now()>=until)return reply(403,{reason:"outside_schedule"});
        await audit({actor:user.name,event:"login"});
        setCookie(ticket);
        return reply(200,status(user,ticket,s.data));
      }
      record=await runtime(account);
    }
    return reply(409,{reason:"retry"});
  }
  function status(user,ticket,data){
    const now=Date.now(),allowed=permissions(data,user,now);
    return {configured:true,mode:"family",watermark:user.name,viewId:hash("view:"+ticket.token).slice(0,22),until:ticket.until,now,channels:[...allowed.keys()],
      deadlines:Object.fromEntries([...allowed].map(([n,t])=>[n,Math.min(t,ticket.until)]))};
  }
  async function lookup(){
    if(session?.kind!=="family"||!Number.isSafeInteger(session.until)||session.until<=Date.now())return null;
    const s=await read();
    const user=s.data.users.find(u=>u.id===session.id&&!u.paused);
    const account=user&&s.accounts.find(a=>a.id===user.id);
    const record=account&&await runtime(account);
    const login=record?.data.login;
    if(!login||login.expiresAt!==session.until||login.hash!==hash(session.token)||session.until<=Date.now())return null;
    const state=status(user,session,s.data);
    if(!state.channels.length||state.now>=session.until)return null;
    return {record,login,state};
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
    if(method==="GET"&&!query.size)return reply(200,current.state);
    if(method==="POST"&&query.size===1&&query.has("presencia")){
      if(request.body?.viewId!==current.state.viewId)return reply(403);
      current.login.checkAt=Date.now()+900000;
      if(!await persist(current.record))return reply(409);
      return reply(200,{ok:true});
    }
    if(method!=="POST"||query.size!==1||!query.has("familia"))return reply(403);
    const channel=FAMILY.find(n=>String(n)===query.get("familia"));
    if(!channel||!current.state.deadlines[channel])return reply(403);
    current.login.checkAt??=Date.now()+900000;
    if(Date.now()>=current.login.checkAt)return reply(428,{reason:"presence"});
    const lease=nonce();
    current.login.lease=lease;
    if(!await persist(current.record))return reply(409);
    if(Date.now()>=current.state.deadlines[channel])return reply(403);
    const refresh=async()=>{
      const next=await lookup();
      return next?.login.lease===lease?next.state.deadlines[channel]||0:0;
    };
    return send(channel,current.state.deadlines[channel],current.login.relay,refresh,current.state.watermark,current.login.checkAt);
  }
  return {login,handle,read,view,save,revoke};
}
