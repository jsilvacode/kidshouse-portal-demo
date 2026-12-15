import {setTimeout as wait} from "node:timers/promises";
import {FAMILY} from "./hik.mjs";

const busy=()=>Object.assign(Error("At capacity"),{stage:"busy"});
// Two short, renewable reservations per channel across all Vercel instances.
// Coordinate producers only. No pixels or playback credentials go into the slots.
async function reserve(db,channel,controller){
  let slot,renew,expires,closed=false;
  for(const index of [1,2]){
    const id=channel*10+index;
    const row=await db.source(id);
    if(!row || row.expires>Date.now())continue;
    slot=await db.source(id,{expires:Date.now()+30000},row.revision);
    if(slot)break;
  }
  if(!slot)throw busy();
  const release=async()=>{
    if(closed)return;
    closed=true;
    clearTimeout(renew);
    clearTimeout(expires);
    await db.source(slot.id,{expires:0},slot.revision).catch(()=>{});
  };
  const schedule=()=>{
    expires=setTimeout(()=>controller.abort(),Math.max(0,slot.expires-Date.now()-1000));
    renew=setTimeout(async()=>{
      try{
        const next=await db.source(slot.id,{expires:Date.now()+30000},slot.revision);
        if(!next)throw Error();
        if(closed){
          await db.source(next.id,{expires:0},next.revision);
          return;
        }
        clearTimeout(expires);
        slot=next;
        schedule();
      }catch{controller.abort();}
    },10000);
  };
  schedule();
  return release;
}

export function createPool(){
  const feeds=new Map();
  return async function subscribe({db,channel,signal,start,vp8=false}){
    if(!FAMILY.includes(channel))throw Error("Invalid channel");
    signal.throwIfAborted();
    let feed=feeds.get(channel);
    if(!feed){
      const controller=new AbortController();
      const scope=controller.signal;
      feed={count:0,video:0,controller};
      feeds.set(channel,feed);
      let release,source;
      const stop=()=>{
        if(feeds.get(channel)===feed)feeds.delete(channel);
        feed.cleanup=Promise.allSettled([source?.close(),release?.()]);
      };
      scope.addEventListener("abort",stop,{once:true});
      feed.ready=(async()=>{
        try{
          release=await reserve(db,channel,controller);
          if(scope.aborted){await release();scope.throwIfAborted();}
          source=await start(scope);
          if(scope.aborted){await source.close();scope.throwIfAborted();}
          return source;
        }catch(error){controller.abort();throw error;}
      })();
      let queued,earliest=0;
      // Coalesce demand for the next image, never replay a previous one.
      feed.frame=()=>{
        scope.throwIfAborted();
        if(!queued){
          queued=(async()=>{
            await wait(Math.max(0,earliest-Date.now()),undefined,{signal:scope});
            scope.throwIfAborted();
            earliest=Date.now()+(feed.video?100:310);
            return source.frame(feed.video>0,feed.count>feed.video);
          })().catch(error=>{controller.abort();throw error;}).finally(()=>{queued=null;});
        }
        return queued;
      };
    }
    if(feed.count>=60)throw busy();
    feed.count++;
    if(vp8)feed.video++;
    let closed=false;
    const leave=()=>{
      if(closed)return;
      closed=true;
      signal.removeEventListener("abort",leave);
      if(vp8)feed.video--;
      if(--feed.count===0)feed.controller.abort();
    };
    signal.addEventListener("abort",leave,{once:true});
    try{
      await feed.ready;
      signal.throwIfAborted();
      return {frame:async()=>{
        while(!closed){
          const packet=await feed.frame();
          if(Buffer.isBuffer(packet))return packet;
          if(vp8&&packet.video)return packet.video;
          if(packet.jpeg)return packet.jpeg;
        }
        signal.throwIfAborted();
      },close:async()=>{leave();await feed.cleanup;}};
    }catch(error){leave();throw error;}
  };
}
export const subscribe=createPool();
