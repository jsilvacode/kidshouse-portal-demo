// Trusted administrators only. The manufacturer's playback token is never suitable for family accounts.
import {database} from "./storage.mjs";
import {unwrap,wrap} from "./accounts.mjs";
import {familyStore} from "./family.mjs";
import {newSeed,verify} from "./otp.mjs";
import {subscribe} from "./pool.mjs";
import {transmit} from "./transmit.mjs";
import {createCipheriv, createDecipheriv, createHash, randomBytes,randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {authorize, inventory, getAddress, streamAccess, FAMILY} from "./hik.mjs";

const origin = "https://www.kidshouse.cl";
const cookie = "__Host-kh_operator";
const lifetime = 8 * 3600;
// Temporary server-side exception. Removing a name also invalidates its password-only sessions.
const passwordOnlyAdmins = new Set(["jsilva","criquelme"]);
const b64 = data => data.toString("base64url");
const decode = value => Buffer.from(value, "base64url");
const digest = value => createHash("sha256").update(value).digest();
const context = origin + "/camaras:global:v1:" + FAMILY.join(",");
function encrypt(key, label, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context + label));
  return b64(Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]));
}
function decrypt(key, label, value, max=4096) {
  try {
    if (typeof value!=="string" || value.length>max || !/^[A-Za-z0-9_-]{38,}$/.test(value)) return null;
    const raw = decode(value);
    const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0,12));
    cipher.setAAD(Buffer.from(context + label));
    cipher.setAuthTag(raw.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(12,-16)),cipher.final()]));
  } catch { return null; }
}

// Only 256-bit, randomly generated passwords, never a user-selected phrase.
export function unlock(password) {
  return digest(context + ":unlock:" + password);
}
export function prepare(config) {
  const password = b64(randomBytes(32));
  const envelope = encrypt(unlock(password),":config",config);
  return {password, envelope};
}

export async function playback(config) {
  const {deviceSerial,code} = config;
  const auth = await authorize(config);
  const cameras = await inventory(auth,deviceSerial);
  const {appToken,streamAreaDomain} = await streamAccess(auth);
  const domain = new URL(streamAreaDomain.includes("://") ? streamAreaDomain : "https://" + streamAreaDomain);
  if (domain.protocol !== "https:" || domain.port || domain.username || domain.password ||
      !/^[a-z0-9-]+\.(ezvizlife|hikcentralconnect|hik-connect|hikvision)\.com$/.test(domain.hostname)) throw Error("Invalid region");
  const sources = [];
  for (const channel of FAMILY) {
    if (!cameras.has(channel)) continue;
    if (sources.length) await wait(350);
    try {
      const url = new URL(await getAddress(auth,deviceSerial,cameras,channel,code,1));
      if (url.protocol !== "ezopen:" || ![".live",".hd.live"].some(suffix =>
          url.pathname.endsWith("/"+channel+suffix))) continue;
      if (!url.username) url.username = code;
      sources.push({channel,url:url.href});
    } catch { /* isolate offline channels */ }
  }
  if (!sources.length) throw Error("No video");
  return {appToken, domain:domain.origin, sources};
}

let latest;
async function getVideo(config, envelope) {
  // Coalesce concurrent requests for the same installation. Never reuse the OpenAPI credentials.
  if (!latest || latest.envelope !== envelope || latest.until < Date.now()) {
    const promise = playback(config);
    latest = {envelope,until:Date.now()+45000,promise};
    promise.catch(()=>{ if(latest?.promise===promise) latest=null; });
  }
  return latest.promise;
}

export async function globalAccess(req,res) {
  try {return await serve(req,res);}
  catch {if(!res.headersSent){res.statusCode=503;res.end("{}");}else res.end();}
}
async function serve(req,res) {
  const reply = (code, body={})=>{
    res.statusCode = code;
    res.setHeader("Content-Type","application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  };
  res.setHeader("Cache-Control","private, no-store, max-age=0");
  res.setHeader("Cross-Origin-Resource-Policy","same-origin");
  res.setHeader("X-Content-Type-Options","nosniff");
  const {method,headers} = req;
  if (headers.host !== "www.kidshouse.cl" || (headers["sec-fetch-site"] &&
      headers["sec-fetch-site"] !== "same-origin")) return reply(403);
  const query = new URL(req.url,origin).searchParams;
  if (method === "POST" && (headers.origin !== origin || headers["content-type"] !== "application/json")) return reply(403);
  const setCookie = (value,maxAge=lifetime) => res.setHeader("Set-Cookie",
    cookie+"="+value+"; Max-Age="+(value?maxAge:0)+"; Secure; HttpOnly; Path=/; SameSite=Strict");
  const [version,seed,envelope,extra] = (process.env.KH_GLOBAL_V1 || "").split(".");
  if (version!=="v1" || !/^[\w-]{43}$/.test(seed) || !/^[\w-]{50,4096}$/.test(envelope) || extra !== undefined)
    return reply(503);
  const db=database();
  const key=digest("admins:v2:"+seed+"."+envelope);
  const roles=["jsilva","criquelme"];
  const state=session=>({configured:true,mode:"operator",channels:session?FAMILY:[],until:session?.until,username:session?.username});
  const sessionHash=id=>b64(digest(id));
  const pair=headers.cookie?.split(/;\s*/).find(item=>item.startsWith(cookie+"="));
  const session=decrypt(key,":session",pair?.slice(cookie.length+1));
  const planKey=digest("plan:v1:"+db.pepper);
  const audit=async entry=>{
    const id=randomUUID();
    try{await db.activity({id,sealed:encrypt(planKey,":activity:"+id,{...entry,at:Date.now()})});}
    catch{console.warn("Activity record unavailable");}
  };
  const family=familyStore({db,session,request:req,reply,audit,
    setCookie:ticket=>ticket?setCookie(encrypt(key,":session",ticket),
      Math.max(0,Math.ceil((ticket.until-Date.now())/1000))):setCookie(""),
    seal:(label,data)=>encrypt(planKey,label,data),
    open:(label,value)=>decrypt(planKey,label,value,700000),
    sessionKey:(ticket,value)=>encrypt(key,":relay:"+ticket.token,value)});
  if(method==="POST" && !query.size){
    const {username,password}=req.body||{};
    if(!roles.includes(username))return family.login(username,password);
    if (typeof password!=="string" || password.length>256 || !password) return reply(401);
    // Reserve an attempt atomically to bound parallel password checks.
    const user=await db.operator(username);
    if(!user)return reply(401);
    const fresh=Date.now()-user.window_start>=600000;
    const attempts=fresh?1:user.attempts+1;
    if(attempts>10)return reply(429);
    const reserved=await db.operator(username,{attempts,window_start:fresh?Date.now():user.window_start},user.revision);
    if(!reserved)return reply(429);
    const secret=await unwrap(username,db.pepper+password,reserved.credential);
    if(!secret || !decrypt(secret,":config",envelope)) return reply(401);
    const requireFactor=!passwordOnlyAdmins.has(username);
    let security={};
    if(requireFactor){
      const {otp,setup}=req.body;
      const label=":totp:"+username;
      const enrolled=!!reserved.totp_sealed;
      if(!otp){
        if(enrolled)return reply(202,{factor:true});
        const seed=newSeed();
        return reply(202,{factor:true,seed,setup:encrypt(key,label+":setup",{seed,until:Date.now()+300000})});
      }
      const pending=enrolled?null:decrypt(key,label+":setup",setup);
      const seed=enrolled?decrypt(key,label,reserved.totp_sealed):pending?.until>Date.now()?pending.seed:null;
      const step=seed&&verify(seed,otp,reserved.totp_step);
      if(!step)return reply(401,{reason:"factor"});
      security={totp_step:step,totp_sealed:reserved.totp_sealed||encrypt(key,label,seed)};
    }
    const session={username,until:Date.now()+lifetime*1000,key:b64(secret),id:b64(randomBytes(24)),mfa:requireFactor};
    const previous=requireFactor&&!reserved.totp_sealed?[]:reserved.sessions.slice(-4);
    const sessions=previous.concat(sessionHash(session.id));
    if(!await db.operator(username,{sessions,...security,attempts:0,window_start:0},reserved.revision))return reply(409);
    await audit({actor:username,event:"login"});
    setCookie(encrypt(key,":session",session));
    return reply(200,state(session));
  }
  if(session?.kind==="family")return family.handle(method,query,async(channel,until,relay,refresh,actor,checkAt)=>{
    const secret=decrypt(key,":relay:"+session.token,relay);
    const config=secret&&decrypt(decode(secret),":config",envelope);
    if(!config)return reply(401);
    const keep=process.env.VERCEL?(await import("@vercel/functions")).waitUntil:null;
    const stats={};
    const task=transmit(res,{channel,until,refresh,checkAt,stats,disconnect:req.signal,open:signal=>subscribe({db,channel,signal,vp8:req.body?.codec==="vp8",start:async scope=>{
      const {openCamera}=await import("./relay.mjs");
      return openCamera(config,channel,scope);
    }})}).finally(async()=>{
      if(stats.first)await audit({event:"watch",actor,channel,atStart:stats.first,
        seconds:Math.max(0,Math.round((Math.min(Date.now(),until,checkAt)-stats.first)/1000))});
    });
    keep?.(task);
    return task;
  });
  const user=session?.until>Date.now() && roles.includes(session.username) ? await db.operator(session.username):null;
  const valid=user && user.sessions.includes(sessionHash(session.id)) &&
    ((session.mfa===true && !!user.totp_sealed) || (session.mfa===false && passwordOnlyAdmins.has(user.username)));
  if(method==="GET" && !query.size)return reply(200,state(valid?session:null));
  if(method==="POST" && query.has("logout")){
    if(valid){
      const sessions=user.sessions.filter(id=>id!==sessionHash(session.id));
      if(!await db.operator(user.username,{sessions},user.revision))return reply(409);
    }
    setCookie("");
    return reply(200);
  }
  if(!valid)return reply(401);
  if(query.size!==1)return reply(404);
  if(method==="POST" && query.get("revoke")==="")return family.revoke(session,req.body?.id);
  if(method==="GET" && query.get("activity")===""){
    const rows=await db.activity();
    return reply(200,{events:rows.map(r=>decrypt(planKey,":activity:"+r.id,r.sealed)).filter(Boolean)});
  }
  const summary=query.get("resumen")==="";
  if(query.get("plan")==="" || summary){
    if(method==="GET"){
      const record=await family.read(),data=record.data;
      if(summary)return reply(200,{
        totals:{students:data.students.length,parents:data.parents.length,courses:data.courses.length,journeys:data.journeys.length},
        closures:data.closures,journeys:data.journeys.map(({name,start,end,days,startsOn,endsOn})=>({name,start,end,days,startsOn,endsOn}))
      });
      return reply(200,{...family.view(record),admins:roles});
    }
    if(summary || method!=="POST")return reply(405);
    return family.save(session,roles);
  }
  if(method==="POST" && query.get("password")===""){
    const {current,next}=req.body||{};
    if(typeof next!=="string"||next.length<14||next.length>128||typeof current!=="string"||current.length>256||current===next)return reply(400);
    const secret=await unwrap(user.username,db.pepper+current,user.credential);
    if(!secret)return reply(401);
    const credential=await wrap(user.username,db.pepper+next,secret);
    if(!await db.operator(user.username,{credential,sessions:[],attempts:0,window_start:0},user.revision))return reply(409);
    setCookie("");
    return reply(200);
  }
  if(method!=="POST" || query.get("video")!=="" || Object.keys(req.body||{}).length)return reply(404);
  const config=decrypt(decode(session.key),":config",envelope);
  if(!config)return reply(401);
  try {
    const result=await getVideo(config,envelope);
    if(session.until<=Date.now())return reply(401);
    await audit({actor:user.username,event:"monitor",channels:result.sources.map(s=>s.channel)});
    return reply(200,{...result,watermark:user.username});
  } catch {return reply(502);}
}
