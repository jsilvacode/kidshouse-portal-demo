// Single trusted operator only. The manufacturer's playback token is never suitable for family accounts.
import {createCipheriv, createDecipheriv, createHash, randomBytes} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {authorize, inventory, getAddress, streamAccess, FAMILY} from "./hik.mjs";

const origin = "https://www.kidshouse.cl";
const cookie = "__Host-kh_operator";
const lifetime = 8 * 3600;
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
function decrypt(key, label, value) {
  try {
    if (!/^[A-Za-z0-9_-]{38,4096}$/.test(value)) return null;
    const raw = decode(value);
    const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0,12));
    cipher.setAAD(Buffer.from(context + label));
    cipher.setAuthTag(raw.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(12,-16)),cipher.final()]));
  } catch { return null; }
}

// Only 256-bit, randomly generated passwords, never a user-selected phrase.
function unlock(password) {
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
  const setCookie = value => res.setHeader("Set-Cookie",
    cookie+"="+value+"; Max-Age="+(value?lifetime:0)+"; Secure; HttpOnly; Path=/; SameSite=Strict");
  if (method === "POST" && query.has("logout")) {
    setCookie("");
    return reply(200);
  }
  const [version,seed,envelope,extra] = (process.env.KH_GLOBAL_V1 || "").split(".");
  if (version!=="v1" || !/^[\w-]{43}$/.test(seed) || !/^[\w-]{50,4096}$/.test(envelope) || extra !== undefined)
    return reply(503);
  const key = digest(seed+"."+envelope);
  const publicState = until => ({configured:true, mode:"operator", channels:until?FAMILY:[],until});
  if (method === "POST" && !query.size) {
    const {username,password} = req.body || {};
    if (username!=="global" || typeof password!=="string" || !/^[\w-]{43}$/.test(password)) return reply(401);
    const secret = unlock(password);
    if (!decrypt(secret,":config",envelope)) return reply(401);
    const until = Date.now() + lifetime*1000;
    setCookie(encrypt(key,":session",{until,key:b64(secret)}));
    return reply(200,publicState(until));
  }
  const pair = headers.cookie?.split(/;\s*/).find(item=>item.startsWith(cookie+"="));
  const session = decrypt(key,":session",pair?.slice(cookie.length+1));
  const valid = session?.until > Date.now();
  if (method==="GET" && !query.size) return reply(200,publicState(valid?session.until:undefined));
  if (!valid) return reply(401);
  if (method!=="POST" || query.size!==1 || query.get("video")!=="" || Object.keys(req.body||{}).length) return reply(404);
  const config = decrypt(decode(session.key),":config",envelope);
  if (!config) return reply(401);
  try {
    const result = await getVideo(config,envelope);
    if (session.until<=Date.now()) return reply(401);
    return reply(200,result);
  } catch {return reply(502);}
}
