// Pairing uses an independent, short-lived code. Only sealed snapshots leave the device.
var deviceSync=(function(){
  'use strict';
  const endpoint='https://aura-devices-v1.gnaidu05.workers.dev/v1';
  const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ', storageKey='aura_device_v1';
  let token='',version=0,remote=null,invite='',expiry=0,pending=null,timer,update,source,notify;
  let status='',last=0,attached=false;
  try{token=localStorage.getItem(storageKey)||''}catch(e){}
  if(!/^[a-f0-9]{64}$/.test(token))token='';
  function random(n){return crypto.getRandomValues(new Uint8Array(n))}
  function hex(bytes){return Array.from(bytes,b=>('0'+b.toString(16)).slice(-2)).join('')}
  function encode(bytes){
    let s='';
    for(let i=0;i<bytes.length;i+=4096)s+=String.fromCharCode(...bytes.subarray(i,i+4096));
    return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  }
  function decode(text){return Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0))}
  function utf8(s){return new TextEncoder().encode(s)}
  async function digest(label,secret){
    return new Uint8Array(await crypto.subtle.digest('SHA-256',utf8('aura-v1/'+label+'/'+secret)));
  }
  async function key(secret){
    return crypto.subtle.importKey('raw',await digest('payload',secret),'AES-GCM',false,['encrypt','decrypt']);
  }
  async function seal(secret,obj){
    const iv=random(12);
    const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(secret),utf8(JSON.stringify(obj)));
    const result=new Uint8Array(12+bytes.byteLength);
    result.set(iv);result.set(new Uint8Array(bytes),12);
    return encode(result);
  }
  async function open(secret,data){
    const buf=decode(data);
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:buf.slice(0,12)},await key(secret),buf.slice(12));
    return JSON.parse(new TextDecoder().decode(clear));
  }
  async function request(op,secret,obj,rev){
    const body={op,slot:hex(await digest('address',secret)),version:rev};
    if(obj!==undefined)body.data=await seal(secret,obj);
    const abort=new AbortController(),id=setTimeout(()=>abort.abort(),12000);
    try{
      const response=await fetch(endpoint,{method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:abort.signal});
      if(!response.ok)throw Object.assign(new Error('Device sync'),{code:response.status,op});
      return await response.json();
    }finally{clearTimeout(id)}
  }
  function state(){
    return {paired:!!token,code:expiry>Date.now()?invite:'',expiry,status,last,busy:!!pending,
      supported:!!(window.crypto&&crypto.subtle&&window.TextEncoder&&window.AbortController)};
  }
  function remember(value){
    if(value)localStorage.setItem(storageKey,value);
    else localStorage.removeItem(storageKey);
    token=value;version=0;remote=null;last=0;invite='';expiry=0;
  }
  function schedule(){
    clearTimeout(timer);
    if(token)timer=setTimeout(()=>run('sync'),800);
  }
  async function sync(){
    if(!token)return;
    for(let i=0;i<4;i++){
      let reply;
      try{reply=await request('read',token,undefined,version)}
      catch(e){if(e.code===404)remember('');throw e}
      if(reply.data){
        remote=await open(token,reply.data);
        version=reply.version;
      }
      update(remote);
      const local=source();
      if(JSON.stringify(remote)===JSON.stringify(local)){last=Date.now();return}
      try{
        const saved=await request('write',token,local,version);
        version=saved.version;remote=local;last=Date.now();
        if(JSON.stringify(local)!==JSON.stringify(source()))schedule();
        return;
      }catch(e){if(e.code!==409)throw e}
    }
    throw {code:409};
  }
  async function perform(action,value){
    if(action==='leave'){remember('');return}
    if(action==='delete'){
      if(token)await request('delete',token);
      remember('');return;
    }
    if(action==='join'&&!token){
      const code=value.toUpperCase().replace(/[\s-]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1');
      if(code.length!==16||Array.from(code).some(c=>!alphabet.includes(c)))throw {code:400,op:'claim'};
      localStorage.setItem(storageKey,'');
      const packet=await request('claim',code);
      const secret=await open(code,packet.data);
      if(!/^[a-f0-9]{64}$/.test(secret))throw {code:400,op:'claim'};
      remember(secret);
    }
    if(action==='cancel'){
      if(invite&&expiry>Date.now())await request('cancel',invite).catch(e=>{if(e.code!==404)throw e});
      invite='';expiry=0;return;
    }
    if(action==='pair'&&!token){
      localStorage.setItem(storageKey,'');
      const secret=hex(random(32));
      await request('new',secret,source());
      remember(secret);
    }
    await sync();
    if(action==='pair'&&token){
      if(invite)await perform('cancel');
      const code=Array.from(random(16),n=>alphabet[n%32]).join('');
      await request('invite',code,token);
      invite=code;expiry=Date.now()+300000;
    }
  }
  function run(action,value){
    if(pending){
      if(action==='sync')schedule();
      return pending;
    }
    status='';
    pending=Promise.resolve().then(()=>perform(action,value)).catch(e=>{
      status=e.op==='claim'&&(e.code===400||e.code===404)?'Code invalid, expired or already used. Get a new code.':
        e.code===404?'This sync profile has expired or was deleted. Your local data is still here.':
        e.code===413?'Profile too large to sync. Remove some favourites and try again.':
        e.code===429?'Too many requests. Try again in a minute.':
        e.code===409?'Another device made changes. Try syncing again.':
        e.name==='QuotaExceededError'||e.name==='SecurityError'?'Enable local storage to link this device.':
        'Could not reach sync. Local changes are safe. Try again when online.';
    }).finally(()=>{pending=null;notify(state())});
    notify(state());
    return pending;
  }
  function init(get,merge,callback){
    if(attached)return;
    attached=true;source=get;update=merge;notify=callback;
    function wake(){if(token&&!document.hidden&&!pending)run('sync')}
    addEventListener('online',wake);
    document.addEventListener('visibilitychange',wake);
    addEventListener('storage',e=>{
      if(e.key===storageKey&&e.newValue!==token)location.reload();
    });
    setInterval(wake,60000);
    wake();
  }
  return {init,run,state,changed:schedule};
})();
