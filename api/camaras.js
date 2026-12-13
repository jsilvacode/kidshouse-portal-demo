import { globalAccess } from "../lib/global.mjs";
import { FAMILY, inventory, authorize, checked, getAddress } from "../lib/hik.mjs";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const site = "https://www.kidshouse.cl";
const cookie = "__Host-kh_view";
const lifetime = 900;
const digest = value => createHash("sha256").update(value).digest();

function config() {
  const { HIK_APP_KEY: appKey, HIK_SECRET_KEY: secretKey, HIK_DEVICE_SERIAL: deviceSerial,
    HIK_DEVICE_CODE: code, KH_VIEWER: user, KH_PASSWORD_SHA256: hash, KH_SESSION_KEY: key } = process.env;
  if (!appKey || !secretKey || !deviceSerial || !user || !/^[a-f0-9]{64}$/.test(hash)
      || !key || key.length < 32 || !code) return null;
  return { appKey, secretKey, deviceSerial, code, user, hash,
    key: digest(JSON.stringify([key, user, hash, deviceSerial, FAMILY])) };
}

// Bind each encrypted media locator to the authenticated browser session.
function seal(config, context, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(Buffer.from(context));
  return Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final(),
    cipher.getAuthTag()]).toString("base64url");
}

function open(config, context, value) {
  if (!value || !/^[\w-]{38,6144}$/.test(value)) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", config.key, raw.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(raw.subarray(-16));
    const data = JSON.parse(Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]));
    return data.until > Date.now() ? data : null;
  } catch { return null; }
}

let source;
async function liveURL(cfg, channel) {
  if (!FAMILY.includes(channel)) throw Error("Forbidden");
  if (!source || source.until < Date.now()) {
    const promise = authorize(cfg).then(async auth => ({
      auth, cameras: await inventory(auth, cfg.deviceSerial)
    }));
    source = { promise, until: Date.now() + 60000 };
  }
  const pending = source;
  try {
    const { auth, cameras } = await pending.promise;
    const href = await getAddress(auth,cfg.deviceSerial,cameras,channel,cfg.code);
    return checked(href, true);
  } catch (err) {
    if (source === pending && !err.message.startsWith("Hikvision EVZ")) source = null;
    throw err;
  }
}

async function media(res, cfg, session, url, channel) {
  const upstream = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!upstream.ok) throw Error("Stream unavailable");
  const data = Buffer.from(await upstream.arrayBuffer());
  if (!data.length || data.length > 4200000) throw Error("Invalid size");
  if (data.subarray(0, 7).toString() === "#EXTM3U") {
    function protect(path) {
      const href = checked(new URL(path, url), true).href;
      return "/api/camaras?media=" + seal(cfg, session.id, { channel, href, until: session.until });
    }
    const lines = data.toString().split(/\r?\n/);
    if (lines.includes("#EXT-X-ENDLIST")) throw Error("Stream ended");
    const body = lines.map(line => {
      if (!line.trim()) return "";
      if (!line.startsWith("#")) return protect(line.trim());
      return line.replace(/URI="([^"]+)"/g, (_, path) => 'URI="' + protect(path) + '"');
    }).join("\n");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    return res.end(body);
  }
  const type = upstream.headers.get("content-type")?.split(";")[0].toLowerCase();
  if (!["video/mp2t", "video/mp4", "audio/mp4", "application/octet-stream"].includes(type)) {
    throw Error("Invalid media");
  }
  res.setHeader("Content-Type", type);
  res.end(data);
}

export default async function handler(req, res) {
  if (process.env.KH_GLOBAL_V1) return globalAccess(req,res);
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reply = (code, data = {}) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  };
  const setCookie = value => res.setHeader("Set-Cookie",
    cookie + "=" + value + "; Max-Age=" + (value ? lifetime : 0) + "; Path=/; Secure; SameSite=Strict; HttpOnly");
  if (req.headers.host !== new URL(site).host || (req.headers["sec-fetch-site"] &&
      req.headers["sec-fetch-site"] !== "same-origin")) return reply(403);
  const cfg = config();
  const query = new URL(req.url, site).searchParams;
  if (req.method === "POST") {
    if (req.headers.origin !== site || req.headers["content-type"] !== "application/json") return reply(403);
    if (query.has("logout")) { setCookie(""); return reply(200); }
    if (!cfg) return reply(503);
    const { username, password } = req.body ?? {};
    if (typeof password !== "string" || password.length > 256 || password.length < 20
        || !timingSafeEqual(digest(password), Buffer.from(cfg.hash, "hex")) || username !== cfg.user) return reply(401);
    const until = Date.now() + lifetime * 1000;
    setCookie(seal(cfg, "login", { until, id: randomBytes(24).toString("hex") }));
    return reply(200, { channels: FAMILY, until });
  }
  if (req.method !== "GET") return reply(405);
  const value = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(cookie + "="));
  const session = cfg && open(cfg, "login", value?.slice(cookie.length + 1));
  if (!query.size) return reply(200, { configured: !!cfg, channels: session ? FAMILY : [], until: session?.until });
  if (!session) return reply(401);
  try {
    if (query.size !== 1) return reply(400);
    if (query.has("media")) {
      const item = open(cfg, session.id, query.get("media"));
      if (!item || !FAMILY.includes(item.channel)) return reply(403);
      return await media(res, cfg, session, checked(item.href, true), item.channel);
    }
    const channel = FAMILY.find(n => String(n) === query.get("channel"));
    if (!channel) return reply(404);
    const href = (await liveURL(cfg, channel)).href;
    return reply(200, { playlist: "/api/camaras?media=" + seal(cfg, session.id, { channel, href, until: session.until }) });
  } catch { return reply(502); }
}
