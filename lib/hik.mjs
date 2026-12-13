// The numbers are physical DVR channels. Never treat a position in the result list as a channel.
export const FAMILY = Object.freeze([3, 4, 5, 6, 7, 8, 10]);

export function checked(value, media = false) {
  const url = new URL(value);
  const allowed = media ? ["hikcentralconnect.com", "hik-connect.com", "hikvision.com", "ezvizlife.com"]
    : ["hikcentralconnect.com"];
  if (url.protocol !== "https:" || url.port || url.username || url.password
      || !allowed.some(name => url.hostname.endsWith("." + name))) throw Error("Unexpected provider");
  return url;
}

async function call(base, path, body, token) {
  const response = await fetch(new URL("/api/hccgw/" + path, checked(base)), {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", ...(token && { Token: token }) },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw Error("HTTP " + response.status);
  const result = await response.json();
  if (String(result.errorCode) !== "0" || !result.data) {
    const code = String(result.errorCode);
    const err = Error("Hikvision " + (/^[A-Z0-9_-]{1,16}$/.test(code) ? code : "error"));
    const reason = result.message ?? result.errorMsg ?? result.errorMessage ?? "";
    err.detail = String(reason).replace(/[a-zA-Z0-9_-]{7,}/g, word => /[0-9]/.test(word) || word.length > 18 ? "..." : word)
      .replace(/[^a-zA-Z .,()_:?-]/g,"").slice(0,130);
    throw err;
  }
  return result.data;
}

export async function authorize({appKey, secretKey}) {
  const { accessToken, areaDomain, expireTime } = await call(
    "https://isa.hikcentralconnect.com", "platform/v1/token/get", { appKey, secretKey });
  if (!accessToken || !areaDomain) throw Error("Missing authorization");
  return { accessToken, areaDomain:checked(areaDomain).origin, expireTime };
}

export async function inventory({ accessToken, areaDomain }, deviceSerial) {
  const data = await call(areaDomain, "resource/v1/areas/cameras/get", {
    pageIndex:1, pageSize:100, filter:{ deviceSerialNo:deviceSerial }
  }, accessToken);
  const cameras = data.camera ?? data.cameraList;
  if (!Array.isArray(cameras)) throw Error("Invalid camera list");
  const selected = new Map();
  const ids = new Set();
  for (const camera of cameras) {
    const serial = camera.device?.devInfo?.serialNo ?? camera.deviceSerial;
    if (!serial || serial !== deviceSerial) continue;
    if (!camera.id || ids.has(camera.id)) throw Error("Ambiguous resource");
    ids.add(camera.id);
    const channel = Number(camera.device?.channelInfo?.no ?? camera.cameraNo);
    if (!FAMILY.includes(channel)) continue;
    if (selected.has(channel)) throw Error("Ambiguous channel");
    selected.set(channel, { id:camera.id, online:String(camera.online)==="1" });
  }
  return selected;
}

export async function getAddress(auth, deviceSerial, cameras, channel, code, protocol = 2) {
  if (!FAMILY.includes(channel) || !cameras.has(channel)) throw Error("Unavailable channel");
  const data = await call(auth.areaDomain, "video/v1/live/address/get", {
    code, deviceSerial, resourceId:cameras.get(channel).id, type:"1", protocol, quality:2, expireTime:900
  }, auth.accessToken);
  const playUrl = data.playUrl ?? data.url ?? data.playURL ?? data.liveAddress ?? (typeof data === 'string' ? data : null);
  if (typeof playUrl!=="string") {
    const err=Error("Missing playback URL");
    err.detail=Object.keys(data).filter(s=>/^[A-Za-z]{1,24}$/.test(s)).join(", ");
    throw err;
  }
  return playUrl;
}

export async function streamAccess(auth) {
  const {appToken, streamAreaDomain} = await call(auth.areaDomain, "platform/v1/streamtoken/get", undefined, auth.accessToken);
  if (!appToken || !streamAreaDomain) throw Error("Missing authorization");
  return {appToken,streamAreaDomain};
}
