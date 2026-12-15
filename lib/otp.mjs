import {randomBytes,createHmac,timingSafeEqual} from "node:crypto";
const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newSeed(){
  const bits=[...randomBytes(20)].map(n=>n.toString(2).padStart(8,"0")).join("");
  return bits.match(/.{5}/g).map(b=>alphabet[parseInt(b,2)]).join("");
}
export function otp(seed,step){
  if(!/^[A-Z2-7]{32}$/.test(seed))throw Error("Invalid factor");
  const bits=[...seed].map(c=>alphabet.indexOf(c).toString(2).padStart(5,"0")).join("");
  const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest=createHmac("sha1",key).update(counter).digest();
  return String((digest.readUInt32BE(digest[19]&15)&0x7fffffff)%1000000).padStart(6,"0");
}
export function verify(seed,code,last,now=Date.now()){
  if(typeof code!=="string"||!/^\d{6}$/.test(code))return null;
  const step=Math.floor(now/30000);
  for(const candidate of [step,step-1,step+1]){
    if(candidate>(last??-1)&&timingSafeEqual(Buffer.from(code),Buffer.from(otp(seed,candidate))))return candidate;
  }
  return null;
}
