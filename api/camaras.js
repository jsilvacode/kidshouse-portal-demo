import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const site = "https://www.kidshouse.cl";
const cookie = "__Host-kh_view";
const lifetime = 900;
const digest = value => createHash("sha256").update(value).digest();

function config() {
  const { HIK_APP_KEY: appKey, HIK_SECRET_KEY: secretKey, HIK_DEVICE_SERIAL: deviceSerial,
    HIK_CAMERA_IDS, KH_VIEWER: user, KH_PASSWORD_SHA256: hash, KH_SESSION_KEY: key } = process.env;
  const ids = HIK_CAMERA_IDS?.split(",").map(id => id.trim());
  if (!appKey || !secretKey || !deviceSerial || !user || !/^[a-f0-9]{64}$/.test(hash)
      || !key || key.length < 32 || !ids?.length || ids.length > 4
      || !ids.every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id))) return null;
  return { appKey, secretKey, deviceSerial, ids, user, hash,
    key: digest(JSON.stringify([key, user, hash, deviceSerial, ids])) };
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

function checked(value, media = false) {
  const url = new URL(value);
  const allowed = media ? ["hikcentralconnect.com", "hik-connect.com", "hikvision.com", "ezvizlife.com"]
    : ["hikcentralconnect.com"];
  if (url.protocol !== "https:" || url.port || url.username || url.password
      || !allowed.some(name => url.hostname.endsWith("." + name))) throw Error("Unexpected provider");
  return url;
}

async function call(base, path, body, token) {
  const response = await fetch(new URL("/api/hccgw/" + path, checked(base)), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", ...(token && { Token: token }) },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw Error("Provider unavailable");
  const result = await response.json();
  if (String(result.errorCode) !== "0" || !result.data) throw Error("Provider rejected request");
  return result.data;
}

let auth;
async function liveURL({ appKey, secretKey, deviceSerial, ids }, index) {
  if (!auth) {
    auth = call("https://isa.hikcentralconnect.com", "platform/v1/token/get", { appKey, secretKey });
  }
  try {
    const { areaDomain, accessToken, expireTime } = await auth;
    if (!accessToken || !areaDomain) throw Error("Missing authorization");
    if (Number(expireTime) * 1000 < Date.now() + 60000) auth = null;
    const { playUrl } = await call(areaDomain, "video/v1/live/address/get", {
      deviceSerial, resourceId: ids[index], type: "1", protocol: 2, quality: 2, expireTime: lifetime
    }, accessToken);
    return checked(playUrl, true);
  } catch (err) { auth = null; throw err; }
}

async function media(res, cfg, session, url) {
  const upstream = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!upstream.ok) throw Error("Stream unavailable");
  const data = Buffer.from(await upstream.arrayBuffer());
  if (!data.length || data.length > 4200000) throw Error("Invalid size");
  if (data.subarray(0, 7).toString() === "#EXTM3U") {
    function protect(path) {
      const href = checked(new URL(path, url), true).href;
      return "/api/camaras?media=" + seal(cfg, session.id, { href, until: session.until });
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
    return reply(200, { count: cfg.ids.length, until });
  }
  if (req.method !== "GET") return reply(405);
  const value = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(cookie + "="));
  const session = cfg && open(cfg, "login", value?.slice(cookie.length + 1));
  if (!query.size) return reply(200, { configured: !!cfg, count: session ? cfg.ids.length : 0, until: session?.until });
  if (!session) return reply(401);
  try {
    if (query.has("media")) {
      const item = open(cfg, session.id, query.get("media"));
      if (!item) return reply(403);
      return await media(res, cfg, session, checked(item.href, true));
    }
    const channel = query.get("channel");
    if (!/^[1-4]$/.test(channel) || channel > cfg.ids.length) return reply(404);
    const href = (await liveURL(cfg, Number(channel) - 1)).href;
    return reply(200, { playlist: "/api/camaras?media=" + seal(cfg, session.id, { href, until: session.until }) });
  } catch { return reply(502); }
}
