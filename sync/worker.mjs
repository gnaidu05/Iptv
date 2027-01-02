// Opaque, versioned snapshots. The device keeps both the encryption key and the pairing code.
const origin = 'https://gnaidu05.github.io';
const headers = {
  'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600', 'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};
function reply(code, data={}) {return Response.json(data,{status:code,headers})}
const MAX=110000, DAY=86400000;
export default {
  async fetch(request,env){
    if(request.headers.get('Origin')!==origin || new URL(request.url).pathname!=='/v1')return reply(403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(request.method!=='POST'||request.headers.get('Content-Type')!=='application/json')return reply(400);
    if(!(await env.LIMIT.limit({key:request.headers.get('CF-Connecting-IP')||'unknown'})).success)return reply(429);
    if(Number(request.headers.get('Content-Length')||Infinity)>MAX+512)return reply(413);
    let body;
    try{body=await request.json()}catch{return reply(400)}
    if(!body||typeof body.slot!=='string'||!/^[0-9a-f]{64}$/.test(body.slot))return reply(400);
    const {op,slot,version,data}=body;
    if(!['new','read','write','delete','invite','claim','cancel'].includes(op))return reply(400);
    if(['new','write','invite'].includes(op)&&
       (typeof data!=='string'||data.length<40||data.length>(op==='invite'?512:MAX)||!/^[-_A-Za-z0-9]+$/.test(data)))return reply(400);
    if(op==='write'&&(!Number.isSafeInteger(version)||version<1))return reply(400);
    const type=['invite','claim','cancel'].includes(op)?'pair':'state';
    const stub=env.PROFILES.get(env.PROFILES.idFromName(type+':'+slot));
    const result=await stub.fetch('https://internal/',{method:'POST',body:JSON.stringify({op,version,data})});
    return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}});
  }
};

export class Profile {
  constructor(ctx){this.store=ctx.storage}
  async fetch(request){
    const {op,data,version}=await request.json();
    const now=Date.now();
    const [code,record]=await this.store.transaction(async tx=>{
      const row=await tx.get('record');
      const active=row&&row.until>now;
      if(op==='invite'||op==='new'){
        if(active)return [409];
      }else if(!active)return [404];
      if(op==='claim'||op==='cancel'||op==='delete'){
        await tx.delete('record');
        await tx.deleteAlarm();
        return [200,op==='claim'?{data:row.data}:{}];
      }
      if(op==='read')return [200,version===row.version?{version}:row];
      if(op==='write'&&version!==row.version)return [409];
      const next={version:active?row.version+1:1,data,until:now+(op==='invite'?300000:90*DAY)};
      await tx.put('record',next);
      await tx.setAlarm(next.until);
      return [200,{version:next.version,until:next.until}];
    });
    return reply(code,record);
  }
  async alarm(){
    await this.store.transaction(async tx=>{
      const row=await tx.get('record');
      if(row&&row.until<=Date.now())await tx.delete('record');
      else if(row)await tx.setAlarm(row.until);
    });
  }
}
