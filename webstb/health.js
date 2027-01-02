// Local-only diagnostics. Never save stream URLs, provider replies or account details.
var health=(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  const prefs='aura_playback_v1';
  function read(key,fallback){
    try{return JSON.parse(localStorage.getItem(key))||fallback}catch(_){return fallback}
  }
  function save(key,value){try{localStorage.setItem(key,JSON.stringify(value))}catch(_){}}
  const options=read(prefs,{});
  const forced=new URLSearchParams(location.search).get('lite')==='1';
  const settings={lite:forced||options.lite===true,auto:options.auto!==false,checks:options.checks!==false};
  let active=null,watch=0,retry=0,reconnect=null,scan=null,started=false;
  const reports=new Map();
  function report(c,label){
    if(!c)return;
    reports.delete(c.num);
    reports.set(c.num,{name:hubClean(c.name),label,time:Date.now()});
    if(reports.size>24)reports.delete(reports.keys().next().value);
    if($('help').classList.contains('show'))draw();
  }
  function stop(){
    clearInterval(watch);clearTimeout(retry);
    if(reconnect)removeEventListener('online',reconnect);
    reconnect=null;active=null;
  }
  function valid(a){return a&&active===a&&isCurrent(a.session)&&a.channel.num===currentNum}
  function fail(reason){
    const a=active;
    if(!valid(a))return;
    if(TV)save('aura_last_stall',{reason,time:Date.now()});
    const offline=navigator.onLine===false;
    const canRetry=settings.auto&&a.count<2;
    const c=a.channel;
    const session=resetTune();
    destroyHls($('video'));
    if(window.__hideBuf)window.__hideBuf();
    function terminal(){
      if(!isCurrent(session))return;
      stop();
      report(c,navigator.onLine===false?'Offline':'Playback interrupted');
      $('pnosigmsg').innerHTML=navigator.onLine===false
        ?'<b>You’re offline</b>Reconnect, then try this channel again.'
        :'<b>Playback interrupted</b>Try this channel again or switch to another one.';
      pStatus('nosignal');
    }
    if(!canRetry){terminal();return}
    const count=a.count+1;
    report(c,offline?'Offline':reason);
    function resume(){
      if(!isCurrent(session))return;
      if(navigator.onLine===false){
        pStatus('tuning','Waiting for a connection…');
        reconnect=resume;addEventListener('online',resume,{once:true});
        clearTimeout(retry);retry=setTimeout(terminal,30000);return;
      }
      if(document.hidden){
        retry=setTimeout(resume,2000);return;
      }
      playChannel(c.num,count);
    }
    if(offline){resume();return}
    pStatus('tuning','Reconnecting · '+count+' of 2');
    retry=setTimeout(resume,count===1?1500:4500);
  }
  // The media clock can advance with audio while the picture is frozen.
  // Arm only after seeing frames advance on this tune. Some TVs always return 0.
  function pictureStuck(a,v,now){
    if(!TV||!a.started||!v.videoWidth||!v.videoHeight||!v.getVideoPlaybackQuality)return false;
    let q;
    try{q=v.getVideoPlaybackQuality()}catch(_){return false}
    const shown=q.totalVideoFrames-q.droppedVideoFrames;
    if(!Number.isFinite(shown)||shown<=0){a.frames=null;return false}
    if(a.frames==null||shown<a.frames){
      a.frames=shown;a.frameAt=0;
    }else if(shown>a.frames){
      a.frames=shown;a.frameAt=now;
    }
    return !!a.frameAt&&now-a.frameAt>=16000;
  }
  function observe(){
    const a=active;
    if(!valid(a))return;
    const v=$('video'),now=Date.now();
    if(document.hidden||a.started&&v.paused&&!v.ended&&!v.error){
      a.last=now;a.stable=0;a.frames=null;a.seekingSince=0;return;
    }
    if(v.seeking){
      if(!a.seekingSince)a.seekingSince=now;
      a.stable=0;a.frames=null;
      if(now-a.seekingSince>=20000)fail('Seek stalled');
      return;
    }
    if(a.seekingSince){a.last=now;a.seekingSince=0}
    if(pictureStuck(a,v,now)){fail('Picture frozen');return}
    if(v.ended&&a.started){fail('Stream ended');return}
    if(Math.abs(v.currentTime-a.time)>.05&&!v.paused){
      a.time=v.currentTime;a.last=now;
      if(!a.stable)a.stable=now;
      if(!a.started){
        a.started=true;
        report(a.channel,a.count?'Recovered':'Playing');
      }
      if(now-a.stable>=60000)a.count=0;
    }else if(a.started&&now-a.last>=14000){
      fail('Stream stalled');
    }else if(!a.started&&now-a.last>=34000){
      fail('Start timed out');
    }else if(now-a.last>=4000)a.stable=0;
  }
  function begin(c,session,count){
    stop();cancelScan();
    if(c.yt)return;
    active={channel:c,session,count:count||0,last:Date.now(),started:false,time:0,stable:0};
    watch=setInterval(observe,2000);
  }
  function blocked(){
    if(active)report(active.channel,'Unavailable');
    stop();
  }
  function ready(){
    if(!valid(active)||active.started)return;
    active.started=true;active.last=Date.now();active.time=$('video').currentTime;
    report(active.channel,active.count?'Recovered':'Playing');
  }
  // One small, direct manifest request at a time. No video segments, provider or proxy calls.
  function eligible(c){
    return c&&!c.yt&&!c.jio&&!c.atv&&!c.geo&&!c.px&&!c.vlc&&!codecDead.has(c.num)&&
      /^https:\/\/[^/?#]+\/[^?#]*\.m3u8(?:\?|$)/i.test(c.url||'');
  }
  function cancelScan(){
    if(scan)scan.abort();
    scan=null;
  }
  async function playlist(response){
    if(!response.ok||!response.body||!response.body.getReader)return false;
    const reader=response.body.getReader();
    try{
      const decoder=new TextDecoder();
      let head='';
      while(head.length<4096){
        const {done,value}=await reader.read();
        if(done)break;
        head+=decoder.decode(value.subarray(0,4096-head.length),{stream:true});
        if(head.trimStart().startsWith('#EXTM3U')&&/#EXT(?:INF|-X-(?:STREAM-INF|TARGETDURATION|MEDIA):)/.test(head))return true;
      }
      return false;
    }finally{reader.cancel().catch(()=>{})}
  }
  async function check(manual){
    if(scan||inPlayer||document.hidden||!window.AbortController||!window.TextDecoder)return;
    const status=$('checkNote');
    if(navigator.onLine===false){status.textContent='Offline. Reconnect to check channels.';return}
    if(!manual&&(!settings.checks||navigator.connection&&navigator.connection.saveData))return;
    const ids=new Set([...favs,...watchHist]);
    let pool=Array.from(ids).map(byNum).filter(eligible);
    if(!manual)pool=pool.filter(c=>!reports.has(c.num)||Date.now()-reports.get(c.num).time>900000);
    if(manual&&!pool.length)pool=CH.filter(eligible);
    if(!pool.length){
      if(manual)status.textContent='No public HLS playlists available to check.';
      return;
    }
    const controller=scan=new AbortController();
    const list=pool.slice(0,manual?5:1);
    let passed=0;
    $('checkNow').setAttribute('aria-disabled','true');
    try{
      for(const c of list){
        if(inPlayer||document.hidden||controller.signal.aborted)break;
        status.textContent='Checking '+hubClean(c.name)+'…';
        const task=new AbortController();
        const cancel=()=>task.abort();
        controller.signal.addEventListener('abort',cancel);
        const timeout=setTimeout(cancel,5500);
        let ok=false;
        try{
          const response=await fetch(c.url,{signal:task.signal,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',redirect:'error'});
          ok=await playlist(response);
        }catch(_){}
        finally{clearTimeout(timeout);controller.signal.removeEventListener('abort',cancel)}
        if(controller.signal.aborted)break;
        if(ok)passed++;
        report(c,ok?'Playlist reached':'Check inconclusive');
      }
      if(!controller.signal.aborted)status.textContent=passed+' of '+list.length+' playlists reached. Playback can still vary.';
    }finally{
      if(scan===controller)scan=null;
      if(!scan){
        $('checkNow').removeAttribute('aria-disabled');
        if(controller.signal.aborted)status.textContent='Check stopped.';
      }
    }
  }
  function diagnostics(){
    const note=$('stability');
    if(!note||!TV)return;
    const lines=[];
    if(typeof window.auraStability==='string')lines.push(window.auraStability);
    const last=read('aura_last_stall',null);
    if(last&&typeof last.reason==='string'&&Number.isFinite(last.time)){
      lines.push('Last playback issue · '+last.reason+' · '+new Date(last.time).toLocaleString());
    }
    note.hidden=!lines.length;
    note.textContent=lines.join('\n');
  }
  function draw(){
    const box=$('healthList');
    box.textContent='';
    const items=Array.from(reports.values()).reverse().slice(0,5);
    if(!items.length)box.textContent='No checks yet this session.';
    items.forEach(r=>{
      const line=document.createElement('div'),name=document.createElement('span'),value=document.createElement('span');
      name.textContent=r.name;value.textContent=r.label+' · '+new Date(r.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
      line.appendChild(name);line.appendChild(value);box.appendChild(line);
    });
    $('healthCount').textContent=reports.size?reports.size+' recent':'View';
    $('lightNote').textContent=forced?'Light mode is active after a restart. Reopen Aura later to change it.':'Use less memory and prefer up to 720p for live HLS video.';
    $('lightMode').setAttribute('aria-disabled',String(forced));
    for(const button of document.querySelectorAll('[data-play-pref]')){
      const on=settings[button.dataset.playPref];
      button.setAttribute('aria-checked',String(on));
      button.lastElementChild.textContent=on?'On':'Off';
    }
  }
  function init(){
    if(started)return;started=true;
    if(TV&&options.lite===undefined)settings.lite=true;
    document.documentElement.classList.toggle('lite',settings.lite);
    for(const b of document.querySelectorAll('[data-play-pref]')){
      b.onclick=()=>{
        if(b.getAttribute('aria-disabled')==='true')return;
        const k=b.dataset.playPref;
        settings[k]=!settings[k];
        const saved={...settings};
        if(forced)saved.lite=options.lite;
        save(prefs,saved);
        if(k==='lite'){
          document.documentElement.classList.toggle('lite',settings.lite);refreshHome();
        }
        if(k==='checks'&&!settings.checks)cancelScan();
        draw();
      };
    }
    addEventListener('aura-stability',diagnostics);
    $('healthDetails').addEventListener('toggle',()=>{
      if($('healthDetails').open)diagnostics();
    });
    $('checkNow').onclick=()=>check(true);
    $('video').addEventListener('ended',()=>{if(valid(active)&&active.started)observe()});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)cancelScan();
      if(active){active.last=Date.now();active.stable=0;active.frames=null;active.seekingSince=0}
    });
    setTimeout(()=>check(false),20000);
    setInterval(()=>check(false),90000);
    addEventListener('pagehide',cancelScan);
    draw();
  }
  return {init,begin,ready,fail,blocked,stop,draw,settings};
})();
