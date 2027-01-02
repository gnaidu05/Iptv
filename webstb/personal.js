// Device-local ranking. Only explicit favourites, recent IDs and language choices are merged.
var personal=(function(){
  'use strict';
  const key='aura_profile_v1';
  const languages=['Tamil','Hindi','Telugu','Malayalam','Kannada','Marathi','Bengali','English','Gujarati','Punjabi'];
  let state,clock=0,started=false;
  function channel(c){
    if(c.jio||c.atv)return 'n:'+c.num;
    return 'c:'+(c.tvgId||hubClean(c.name).toLowerCase()+'|'+(c.lang||''));
  }
  function film(m){return 'o:'+m.url}
  function legacy(n){const c=byNum(n);return c?channel(c):n>=800000?'n:'+n:null}
  function stamp(){return clock=Math.max(Date.now(),clock+1)}
  function valid(k){
    return typeof k==='string'&&k.length<=400&&
      (/^c:.+/.test(k)||/^n:\d+$/.test(k)||/^o:https:\/\/[^?#\s]+$/.test(k)||k==='off'||
       (k.startsWith('l:')&&languages.includes(k.slice(2))));
  }
  // Signed timestamps retain removals, even if another device was offline.
  function merge(a={},b={}){
    const out={};
    for(const part of ['marks','recent']){
      const left=a[part]||{},right=b[part]||{},all={};
      for(const k of Object.keys(left).concat(Object.keys(right))){
        if(!valid(k))continue;
        const x=Number.isSafeInteger(left[k])?left[k]:0,y=Number.isSafeInteger(right[k])?right[k]:0;
        const v=Math.abs(x)===Math.abs(y)?Math.min(x,y):Math.abs(x)>Math.abs(y)?x:y;
        if(!v)continue;
        clock=Math.max(clock,Math.abs(v));
        all[k]=v;
      }
      const result=out[part]={};
      let live=0,titles=0;
      for(const k of Object.keys(all).sort((x,y)=>Math.abs(all[y])-Math.abs(all[x])||(x<y?-1:1))){
        if(part==='recent'&&(k.startsWith('o:')?++titles>12:++live>8))continue;
        result[k]=all[k];
      }
    }
    return out;
  }
  function persist(){
    try{
      localStorage.setItem(key,JSON.stringify(state));
      localStorage.setItem('stb_favs',JSON.stringify([...favs]));
      localStorage.setItem('stb_hist',JSON.stringify(watchHist));
      localStorage.setItem('aura_ott_saved',JSON.stringify([...ottSaved]));
    }catch(e){toast('Storage unavailable. Changes may only last this session.')}
  }
  function apply(){
    const mapping=new Map();
    CH.forEach(c=>{const k=channel(c);if(!mapping.has(k))mapping.set(k,c.num)});
    function num(id){return id.startsWith('n:')?Number(id.slice(2)):mapping.get(id)}
    const fav=new Set(),saved=new Set();
    for(const id of Object.keys(state.marks)){
      if(state.marks[id]<0)continue;
      if(id.startsWith('o:'))saved.add(id.slice(2));
      else if(num(id))fav.add(num(id));
    }
    favs=fav;ottSaved=saved;
    watchHist=Object.keys(state.recent).map(num).filter(Boolean);
    persist();
  }
  function receive(incoming){
    const next=merge(state,incoming);
    if(JSON.stringify(next)===JSON.stringify(state))return;
    state=next;apply();
    if(!inPlayer&&poweredOn){refreshHome();syncPFav()}
    if(visiblePanel())showChoices();
  }
  function change(id,on,activity=false){
    if(!started||!valid(id))return;
    const group=activity?'recent':'marks';
    state=merge(state,{[group]:{[id]:on?stamp():-stamp()}});
    persist();
    if(window.deviceSync)deviceSync.changed();
  }
  function init(){
    if(started)return;
    let existing;
    try{existing=JSON.parse(localStorage.getItem(key))}catch(e){}
    if(!existing||!existing.marks){
      const marks={},recent={};
      favs.forEach(n=>{const id=legacy(n);if(id)marks[id]=1});
      ottSaved.forEach(url=>{if(typeof url==='string')marks['o:'+url]=1});
      watchHist.slice(0,8).forEach((n,i)=>{const id=legacy(n);if(id)recent[id]=8-i});
      existing={marks,recent};
    }
    state=merge(existing);started=true;apply();
    addEventListener('storage',e=>{
      if(e.key===key&&e.newValue){
        try{receive(JSON.parse(e.newValue))}catch(err){}
      }
    });
    initPanel();
    if(window.deviceSync)deviceSync.init(()=>state,receive,display);
  }
  function saved(m){change(film(m),ottSaved.has(m.url))}
  function opened(m){if(enabled()&&!(m.partner&&partners.copyOnly()))change(film(m),true,true)}
  function enabled(){return started&&!(state.marks.off>0)}
  function liveFav(n){change(legacy(n),favs.has(n))}
  function watched(n){change(legacy(n),true,true)}

  function recentTitles(){
    if(!enabled())return [];
    const available=new Map(OTT.filter(m=>m.type!=='Live TV').map(m=>[film(m),m]));
    return Object.keys(state.recent).map(id=>available.get(id)).filter(Boolean);
  }

  function picks(){
    if(!enabled())return {};
    const weights=new Map(),seen=new Set(),recent=Object.keys(state.recent);
    const bump=(k,n)=>weights.set(k,(weights.get(k)||0)+n);
    const score=k=>weights.get(k)||0;
    function note(item,s,isFilm){
      if(item.lang)bump('lang:'+item.lang,s);
      if(isFilm){
        seen.add(item.id||item.name);bump('service:'+item.provider,s);
        bump('type:'+item.type,s);
        (item.cast||[]).forEach(n=>bump('actor:'+n,s));
      }else bump('genre:'+catOf(item),s);
    }
    const preferred=languages.filter(l=>state.marks['l:'+l]>0);
    preferred.forEach(l=>bump('lang:'+l,12));
    function signal(k){
      const order=recent.indexOf(k);
      return (state.marks[k]>0?5:0)+(order<0?0:3/(1+order*0.18));
    }
    const movies=OTT.filter(m=>m.type!=='Live TV');
    movies.forEach(m=>{const s=signal(film(m));if(s)note(m,s,true)});
    CH.forEach(c=>{const s=signal(channel(c));if(s)note(c,s,false)});
    if(!weights.size)return {};
    function rank(items,value,unique,group,limit){
      const used=new Set(),counts=new Map(),list=[];
      let pool=items.map(item=>({item,value:value(item)})).filter(x=>x.value>0);
      const priority=x=>x.value/(1+(counts.get(group(x.item))||0)*0.24);
      while(pool.length&&list.length<limit){
        pool.sort((a,b)=>priority(b)-priority(a));
        const x=pool.shift().item,id=unique(x),g=group(x);
        if(used.has(id))continue;
        used.add(id);list.push(x);counts.set(g,(counts.get(g)||0)+1);
      }
      return list;
    }
    function language(item){
      return score('lang:'+item.lang)+(preferred.includes(item.lang)?24:0);
    }
    const films=rank(movies.filter(m=>!seen.has(m.id||m.name)&&!(m.provider===XSTREAM&&needsXstreamUpdate)),m=>{
      const cast=(m.cast||[]).reduce((sum,n)=>sum+score('actor:'+n),0);
      const match=language(m)+cast*1.8+score('service:'+m.provider)*0.6+score('type:'+m.type)*0.12;
      return match>0?match+(Number(m.score)||0)*0.2:0;
    },m=>m.id||m.name,m=>m.provider,6);
    const channels=rank(CH.filter(c=>!signal(channel(c))&&!c.geo&&(c.jio||hubPlayable(c))),c=>{
      return language(c)+score('genre:'+catOf(c))*1.4;
    },channel,catOf,10);
    return {films,channels};
  }

  let panel,lastFocus,screen='start',lastCode='',lastPaired=false;
  function visiblePanel(){return panel&&!panel.hidden}
  function initPanel(){
    const launch=document.getElementById('personalLaunch');
    launch.hidden=false;launch.onclick=show;
    panel=document.createElement('div');
    panel.id='aura-profile';panel.hidden=true;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-labelledby','profile-title');
    panel.innerHTML=`<section>
      <header><h2 id="profile-title">For you &amp; sync</h2><button data-do="close" aria-label="Close settings">×</button></header>
      <button id="profile-enable" role="switch">Personalised picks <span></span></button>
      <p>Based on favourites, recent channels and titles you open in Aura.</p>
      <div id="profile-choices" aria-label="Preferred languages"></div>
      <hr><h3>Device sync</h3>
      <p id="sync-state" role="status"></p>
      <div id="sync-controls"></div>
      <small>Sync includes favourites, recent activity and preferences. Sign-ins stay on each device. Cloud data expires 90 days after the last change.</small>
    </section>`;
    document.body.appendChild(panel);
    const choices=document.getElementById('profile-choices');
    for(const l of languages){
      const b=document.createElement('button');b.textContent=l;b.dataset.lang=l;choices.appendChild(b);
    }
    panel.onclick=e=>{
      if(e.target===panel)return hide();
      const b=e.target.closest('button');if(!b)return;
      if(b.dataset.lang||b.id==='profile-enable'){
        const pref=b.dataset.lang?'l:'+b.dataset.lang:'off';
        change(pref,!(state.marks[pref]>0));showChoices();return;
      }
      const a=b.dataset.do;
      if(a==='close')return hide();
      if(['enter','start','confirm'].includes(a)){
        screen=a;display(deviceSync.state(),true);
        const field=panel.querySelector('input');if(field)field.focus();
        return;
      }
      if(a==='join')deviceSync.run(a,document.getElementById('pair-field').value);
      else if(a)deviceSync.run(a);
    };
    setInterval(()=>{
      if(visiblePanel()&&lastCode)display(deviceSync.state());
    },1000);
  }
  function showChoices(){
    const on=enabled(),button=document.getElementById('profile-enable');
    button.setAttribute('aria-checked',String(on));
    button.firstElementChild.textContent=on?'On':'Off';
    document.getElementById('profile-choices').hidden=!on;
    panel.querySelectorAll('[data-lang]').forEach(b=>b.setAttribute('aria-pressed',String(state.marks['l:'+b.dataset.lang]>0)));
  }
  function show(){
    lastFocus=document.activeElement;screen='start';
    panel.hidden=false;showChoices();
    if(window.deviceSync)display(deviceSync.state(),true);
    else document.getElementById('sync-state').textContent='Sync unavailable. Reload Aura and try again.';
    panel.firstElementChild.scrollTop=0;
    document.getElementById('profile-enable').focus({preventScroll:true});
  }
  function hide(){
    if(!visiblePanel())return false;
    panel.hidden=true;document.getElementById('sync-controls').textContent='';
    lastCode='';
    if(!inPlayer)refreshHome();
    if(lastFocus&&lastFocus.isConnected)lastFocus.focus({preventScroll:true});
    return true;
  }
  function display(s,force){
    if(!visiblePanel())return;
    const status=document.getElementById('sync-state'),controls=document.getElementById('sync-controls');
    let message=s.paired?(s.last?'Last synced at '+new Date(s.last).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'Sync enabled on this device.'):'Off. Show code starts encrypted cloud sync. Enter code joins an existing library.';
    if(!s.supported){
      status.textContent='Update your browser or Android WebView to use sync.';controls.textContent='';return;
    }
    if(s.paired!==lastPaired||s.code!==lastCode){force=true;screen='start'}
    lastPaired=s.paired;lastCode=s.code;
    if(s.code)message='Enter on your other device within '+Math.max(1,Math.ceil((s.expiry-Date.now())/60000))+' min. Anyone with this code can join once.';
    if(screen==='enter')message='Enter the one-time code from your other device. This combines both libraries.';
    if(screen==='confirm')message='Delete the cloud copy for all linked devices? Local favourites and history will remain.';
    status.textContent=s.busy?'Syncing…':s.status||message;
    const wasInside=controls.contains(document.activeElement);
    if(force){
      controls.textContent='';
      function button(action,label,cls){
        const b=document.createElement('button');b.dataset.do=action;b.textContent=label;b.className=cls||'';controls.appendChild(b);
      }
      if(screen==='enter'){
        const field=document.createElement('input');field.id='pair-field';field.placeholder='XXXX XXXX XXXX XXXX';
        field.maxLength=23;field.autocomplete='off';field.spellcheck=false;field.setAttribute('aria-label','Pairing code');
        controls.appendChild(field);button('join','Link device','accent');button('start','Cancel');
      }else if(screen==='confirm'){
        button('start','Keep sync');button('delete','Delete cloud copy','danger');
      }else if(s.code){
        const code=document.createElement('output');code.textContent=s.code.match(/.{4}/g).join(' ');
        controls.appendChild(code);button('cancel','Done');
      }else{
        button('pair',s.paired?'Link another device':'Show code','accent');
        if(!s.paired)button('enter','Enter code');
        else{
          button('sync','Sync now');button('leave','Disconnect');button('confirm','Delete cloud copy','danger');
        }
      }
    }
    controls.querySelectorAll('button').forEach(b=>b.setAttribute('aria-disabled',String(s.busy)));
    if(force&&wasInside&&TV)controls.querySelector('input,button').focus();
  }
  function keydown(e){
    if(!visiblePanel())return false;
    const input=e.target.tagName==='INPUT';
    if(e.key==='Escape'||(!input&&e.key==='Backspace'))hide();
    else if(e.key==='Enter'||(!input&&e.key===' ')){
      if(!e.repeat){
        const b=input?panel.querySelector('[data-do=join]'):document.activeElement;
        if(b&&panel.contains(b)&&b.getAttribute('aria-disabled')!=='true')b.click();
      }
    }else if(e.key==='Tab'||(/^Arrow/.test(e.key)&&(!input||/Up|Down/.test(e.key)))){
      const els=Array.from(panel.querySelectorAll('input,button')).filter(el=>el.offsetWidth);
      const step=e.key==='ArrowUp'||e.key==='ArrowLeft'||e.shiftKey?-1:1;
      els[(els.indexOf(document.activeElement)+els.length+step)%els.length].focus();
    }else return true;
    e.preventDefault();return true;
  }
  return {init,liveFav,saved,watched,opened,picks,recentTitles,show,hide,keydown};
})();
