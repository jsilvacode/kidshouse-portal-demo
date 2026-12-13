import {FAMILY} from "./hik.mjs";

export const emptyPlan = () => ({journeys:[], courses:[], students:[], parents:[], users:[]});
const requireValue = value => {if(!value)throw Error("Invalid plan");};
const time = /^([01]\d|2[0-3]):[0-5]\d$/;
const name = (value,max=100) => {
  requireValue(typeof value==="string" && value.trim() && value.length<=max && !/[\x00-\x1f]/.test(value));
  return value.trim();
};
function list(value,allowed){
  requireValue(Array.isArray(value) && value.length<=allowed.size && new Set(value).size===value.length && value.every(v=>allowed.has(v)));
  return [...value];
}
export function validatePlan(raw) {
  const out=emptyPlan(),ids=new Set(),names=new Set(),linked=new Set();
  const references=key=>new Set(out[key].map(row=>row.id));
  for(const key of Object.keys(out)){
    requireValue(Array.isArray(raw[key]) && raw[key].length<=1000);
    const journeys=references("journeys"),courses=references("courses"),students=references("students"),parents=references("parents");
    for(const row of raw[key]){
      const id=name(row.id,36);
      requireValue(/^[a-f0-9-]{36}$/.test(id) && !ids.has(id));
      ids.add(id);
      const item={id,name:name(row.name)};
      if(key==="journeys"){
        requireValue(time.test(row.start) && time.test(row.end) && row.start<row.end);
        const days=list(row.days,new Set([1,2,3,4,5,6,7]));
        requireValue(days.length);
        Object.assign(item,{start:row.start,end:row.end,days});
      }else if(key==="courses"){
        requireValue(journeys.has(row.journeyId));
        Object.assign(item,{journeyId:row.journeyId,channels:list(row.channels,new Set(FAMILY))});
      }else if(key==="students"){
        requireValue(courses.has(row.courseId));
        item.courseId=row.courseId;
      }else if(key==="parents"){
        const email=name(row.email,180).toLowerCase();
        requireValue(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && !names.has(email));
        names.add(email);
        Object.assign(item,{email,studentIds:list(row.studentIds,students)});
      }else{
        const login=item.name.toLowerCase();
        requireValue(/^[a-z0-9][a-z0-9._-]{2,47}$/.test(login) && !["global","jsilva","criquelme"].includes(login)
          && !names.has(login) && parents.has(row.parentId) && !linked.has(row.parentId));
        linked.add(row.parentId);
        names.add(login);
        Object.assign(item,{name:login,parentId:row.parentId,paused:row.paused===true});
      }
      out[key].push(item);
    }
  }
  requireValue(Buffer.byteLength(JSON.stringify(out))<450000);
  return out;
}
