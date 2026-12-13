// This is the only access path to the RLS-protected project. Never expose these headers to the client.
export function database() {
  const {url,apiKey,access,pepper}=JSON.parse(process.env.KH_DATABASE);
  if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || !apiKey || !access || !pepper)throw Error("Missing database");
  async function row(table,field,value,patch,revision){
    const path=new URL("/rest/v1/"+table,url);
    path.searchParams.set(field,"eq."+value);
    if(patch)path.searchParams.set("revision","eq."+revision);
    const response=await fetch(path,{
      method:patch?"PATCH":"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000),
      headers:{apikey:apiKey,"x-kh-app":access,"Content-Type":"application/json",Prefer:"return=representation"},
      body:patch?JSON.stringify({...patch,revision:revision+1,modified_at:new Date().toISOString()}):undefined
    });
    if(!response.ok)throw Error("Database unavailable");
    const rows=await response.json();
    if(!Array.isArray(rows)||rows.length>1)throw Error("Invalid records");
    return rows[0];
  }
  return {pepper,
    operator:(name,patch,revision)=>row("kh_operators","username",name,patch,revision),
    plan:(patch,revision)=>row("kh_plan","id",1,patch,revision)};
}
