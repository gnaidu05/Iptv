// Shared Home curation and navigation. All playback goes through Aura's existing actions.
var cinema=(function(){
  'use strict';
  const icons={
    home:'M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z',
    free:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M8 22h8m-6-13 5 3-5 3Z',
    jio:'M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    ott:'M3 10h18v10H3zM3 10 2 5l18-3 1 5-18 3M7 5l3 4m3-5 3 4',
    fav:'M12 21 3.7 13A5.8 5.8 0 0 1 12 5a5.8 5.8 0 0 1 8.3 8Z',
    play:'M6 3.5 20 12 6 20.5Z',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',
    info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10v.5'
  };
  function icon(name){
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[name]+'"/></svg>';
  }
  const selection=[
    ['Vikram','Action','A string of killings draws an investigator into a secret war against a drug cartel.'],
    ['Maanaadu','Sci-fi','Caught in a time loop, a man has one day to stop an assassination.'],
    ['Kannur Squad','Crime','Four officers follow a murder trail across India, racing to catch a gang on the run.'],
    ['102 Not Out','Comedy','A spirited 102-year-old father sets out to change how his 75-year-old son sees life.'],
    ['Vada Chennai','Drama','A young carrom player gets caught between rival gangs in North Chennai.']
  ];
  let pos=0;
  function available(){
    return selection.map(([name,genre,story])=>({m:OTT.find(m=>m.name===name&&m.provider===XSTREAM&&!needsXstreamUpdate),genre,story})).filter(x=>x.m);
  }
  function button(label,html,fn){
    const b=document.createElement('button');
    b.type='button';b.setAttribute('aria-label',label);b.innerHTML=html;b.onclick=fn;return b;
  }
  function render(host){
    const list=available();
    if(!list.length||!host)return false;
    pos=pos%list.length;
    const {m,genre,story}=list[pos];
    const scene=document.createElement('section');
    scene.className='spotlight tone-'+pos;
    scene.setAttribute('aria-label','Featured movies');
    scene.setAttribute('aria-roledescription','carousel');
    scene.innerHTML='<div class="scene" aria-hidden="true"></div>'+
      '<div class="story" aria-live="polite"><div class="kicker">Spotlight</div>'+
      '<h1>'+esc(m.name)+'</h1><div class="facts">'+
      (m.score&&m.source==='IMDb'?'<strong>★ '+esc(m.score)+'</strong>':'')+
      [m.year,m.lang,genre].filter(Boolean).map(x=>'<span>'+esc(String(x))+'</span>').join('')+'</div>'+
      '<p>'+esc(story)+'</p><div class="story-actions"></div></div><div class="scenes"></div>';
    const picture=scene.firstChild;
    // Use landscape artwork from the catalogue's poster host and then the provider.
    // Never stretch vertical posters or let a missing image cover the illustration.
    const sources=[];
    if(/^tt[0-9]{7,10}$/.test(m.id))sources.push('https://images.metahub.space/background/medium/'+m.id+'/img');
    if(m.art)sources.push(m.art);
    if(sources.length&&!(window.health&&health.settings.lite)){
      const img=new Image();img.alt='';img.referrerPolicy='no-referrer';img.fetchPriority='high';
      function tryNext(){
        if(!sources.length){img.remove();return}
        img.src=sources.shift();
      }
      img.onload=()=>{
        if(img.naturalWidth<400||img.naturalWidth<img.naturalHeight*1.25){tryNext();return}
        picture.classList.add('ready');
      };
      img.onerror=tryNext;picture.appendChild(img);tryNext();
    }
    const actions=scene.querySelector('.story-actions');
    const details=()=>selectOtt(m);
    if(!TV)actions.appendChild(button('Watch '+m.name+' on '+m.provider,icon('play')+'Watch on Airtel',()=>openOtt(m)));
    actions.appendChild(button('Details for '+m.name,icon('info')+'Details',details));
    if(!TV){
      const heart=heartButton();syncHeart(heart,ottSaved.has(m.url),m.name);
      heart.onclick=()=>{
        toggleOtt(m);renderHubRows();
        const next=document.querySelector('.story-actions .htile-fav');if(next)next.focus({preventScroll:true});
      };
      actions.appendChild(heart);
    }
    if(TV){
      const provider=document.createElement('span');provider.textContent=m.provider;actions.appendChild(provider);
    }
    function step(to,index){
      pos=(to+list.length)%list.length;
      render(host);
      if(index!==undefined)host.querySelectorAll('.scenes button')[index].focus({preventScroll:true});
    }
    const controls=scene.lastChild;
    controls.appendChild(button('Previous movie',icon('left'),()=>step(pos-1,0)));
    list.forEach((item,i)=>{
      const tick=button('Show '+item.m.name,'',()=>step(i,i+1));
      tick.setAttribute('aria-current',String(i===pos));controls.appendChild(tick);
    });
    controls.appendChild(button('Next movie',icon('right'),()=>step(pos+1,list.length+1)));
    let start;
    scene.ontouchstart=e=>{start=e.touches.length===1?e.touches[0]:null};
    scene.ontouchend=e=>{
      const t=e.changedTouches[0];
      if(!start||!t)return;
      const x=start.clientX-t.clientX;
      if(Math.abs(x)>55&&Math.abs(x)>1.6*Math.abs(start.clientY-t.clientY))step(pos+Math.sign(x));
      start=null;
    };
    host.textContent='';host.hidden=false;host.appendChild(scene);
    return true;
  }
  function shelves(rows,cap){
    const seen=new Set();
    const id=m=>m.id||m.name;
    for(const row of rows)if(row.ott)row.items.forEach(m=>seen.add(id(m)));
    available().forEach(x=>seen.add(id(x.m)));
    if(window.personal){
      const recent=personal.recentTitles();
      if(recent.length){
        rows.push({title:'Recently opened',items:recent.slice(0,cap),ott:true,rail:true});
        recent.forEach(m=>seen.add(id(m)));
      }
    }
    const ranked=OTT.filter(m=>m.type!=='Live TV'&&m.score&&!(m.provider===XSTREAM&&needsXstreamUpdate))
      .sort((a,b)=>Number(b.score)-Number(a.score)).filter(m=>{
        if(seen.has(id(m)))return false;
        seen.add(id(m));return true;
      });
    if(ranked.length)rows.push({title:'Top rated movies & shows',items:ranked.slice(0,cap),ott:true,rail:true});
  }
  function cover(art,m){
    // Keep the fallback deterministic even after sorting or switching tabs.
    let hash=0;
    for(const c of m.name)hash=(hash*31+c.charCodeAt(0))>>>0;
    art.style.setProperty('--hue',hash%360);
    art.dataset.print=String((hash>>>8)%4);
  }
  function arrows(heading,track){
    if(TV||track.children.length<2)return;
    const nav=document.createElement('span');nav.className='rail-arrows';
    function move(dir){
      track.scrollBy({left:dir*track.clientWidth*.8,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    const label=heading.firstChild.textContent;
    const prev=button('Scroll '+label+' left',icon('left'),()=>move(-1));
    const next=button('Scroll '+label+' right',icon('right'),()=>move(1));
    nav.appendChild(prev);nav.appendChild(next);heading.appendChild(nav);
    function check(){
      nav.hidden=track.scrollWidth<=track.clientWidth+2;
      prev.disabled=track.scrollLeft<2;
      next.disabled=track.scrollLeft+track.clientWidth>=track.scrollWidth-2;
    }
    track.onscroll=check;requestAnimationFrame(check);
  }
  function focus(){
    const host=document.getElementById('tvFeature');
    if(!host||!host.childElementCount)return false;
    tvZone='feature';
    document.querySelectorAll('#tvhome .sel,.tvbtn.kbf').forEach(el=>el.classList.remove('sel','kbf'));
    host.classList.add('active');document.getElementById('main').scrollTop=0;
    return true;
  }
  function key(k){
    const host=document.getElementById('tvFeature');
    if(!host||!host.childElementCount)return false;
    if(tvZone==='feature'){
      if(k==='ArrowLeft'||k==='ArrowRight'){
        const n=available().length;pos=(pos+(k==='ArrowRight'?1:-1)+n)%n;render(host);
      }else if(k==='Enter')host.querySelector('.story-actions button').click();
      else if(k==='ArrowDown'){host.classList.remove('active');tvFocus(0,tvCols[0]||0)}
      else if(k==='ArrowUp'){
        host.classList.remove('active');tvZone='bar';tvBarIdx=0;tvBarBtns()[0].classList.add('kbf');
      }else return false;
      return true;
    }
    if((tvZone==='rails'&&tvRow===0&&k==='ArrowUp')||(tvZone==='bar'&&k==='ArrowDown'))return focus();
    return false;
  }
  return {render,icon,shelves,arrows,focus,key,cover};
})();
