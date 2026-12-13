import {randomBytes,scrypt,createCipheriv,createDecipheriv} from "node:crypto";
import {promisify} from "node:util";

const derive=promisify(scrypt);
const params={N:65536,r:8,p:1,maxmem:100663296};
const aad=name=>Buffer.from("kidshouse:operator:v2:"+name);
const encode=b=>b.toString("base64url");
export async function wrap(name,password,secret) {
  const salt=randomBytes(16),iv=randomBytes(12);
  const key=await derive(password,salt,32,params);
  const cipher=createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(name));
  const encrypted=Buffer.concat([cipher.update(secret),cipher.final()]);
  return encode(Buffer.concat([salt,iv,encrypted,cipher.getAuthTag()]));
}
export async function unwrap(name,password,record) {
  const data=Buffer.from(record,"base64url");
  if(data.length!==76) return null;
  const key=await derive(password,data.subarray(0,16),32,params);
  try {
    const cipher=createDecipheriv("aes-256-gcm",key,data.subarray(16,28));
    cipher.setAAD(aad(name));
    cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(28,-16)),cipher.final()]);
  } catch {return null;}
}
