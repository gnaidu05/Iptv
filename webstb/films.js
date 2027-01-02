// The catalogue contains partner pages only. No Watchmode credentials in the browser.
var films = (function(){
  var panel, previous, active, dirty, initial, mounted=false;
  var star='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 1 3.4 7 7.6 1-5.5 5.3 1.3 7.6L12 18.3l-6.8 3.6 1.3-7.6L1 9l7.6-1z"/></svg>';
  function node(tag,cls,text){
    var e=document.createElement(tag);e.className=cls;
    if(text)e.textContent=text;return e;
  }
  function imageUrl(value){
    return typeof value==='string'&&/^https:\/\/(images\.metahub\.space|m\.media-amazon\.com|image\.tmdb\.org|(?:img|image)\.airtel\.tv|(?:xstreamcp-assets-msp|ultra-assets|nammaflix-assets)\.streamready\.in)\/[^"<>\s]+$/.test(value);
  }
  function score(v){return typeof v==='number'&&v>0&&v<=10?v.toFixed(1):''}
  function trailer(v){return typeof v==='string'&&/^[A-Za-z0-9_-]{11}$/.test(v)?v:''}
  function actors(a){return Array.isArray(a)?a.filter(function(s){return typeof s==='string'&&s.length<80}).slice(0,5):[]}
  function metadata(m,row,supplement){
    m.year=Number.isInteger(row.year)&&row.year>1880&&row.year<2100?row.year:null;
    m.id=/^tt\d{7,10}$/.test(row.id)?row.id:'';
    m.poster=imageUrl(row.poster)?row.poster:'';
    m.art=imageUrl(row.art)?row.art:'';
    m.cast=actors(row.cast);m.trailer=trailer(row.trailer);m.teaser=row.teaser===true;
    m.score=score(row.rating);m.source='IMDb';m.watchmode=false;
    var w=m.id&&supplement[m.id];
    if(w&&Number.isInteger(w.at)&&w.at<=Date.now()/1000+3600&&Date.now()/1000-w.at<28*86400){
      if(!m.score&&score(w.rating)){m.score=score(w.rating);m.source='Watchmode';m.watchmode=true}
      if(!m.cast.length&&actors(w.cast).length){m.cast=actors(w.cast);m.watchmode=true}
      if(!m.trailer&&trailer(w.trailer)){m.trailer=w.trailer;m.watchmode=true}
    }
  }
  function merge(data,extras){
    if(!data||!Array.isArray(data.titles)||!Array.isArray(data.movies)||!initial.length)return;
    var base=new Map(data.titles.filter(Boolean).map(function(t){return [t.name,t]}));
    var seen=new Set(initial.map(function(m){return m.url}));
    initial.forEach(function(m){if(m.type!=='Live TV'&&base.has(m.name))metadata(m,base.get(m.name),extras)});
    var fresh=[];
    data.movies.slice(0,100).forEach(function(row){
      if(!row||row.type!=='Movie'||row.provider!==XSTREAM||!validOtt(row)||seen.has(row.url)||
         typeof row.name!=='string'||row.name.length>90||typeof row.lang!=='string')return;
      var m={name:row.name,type:'Movie',lang:row.lang,provider:XSTREAM,url:row.url,automatic:true};
      metadata(m,row,extras);seen.add(m.url);fresh.push(m);
    });
    OTT=initial.concat(fresh);
    if(!mounted||active)return;
    if(TV&&(tvOtt||tvFavView))refreshTVHome();
    if(!TV&&(hubTab==='ott'||hubFavView))renderHubRows();
    if(document.getElementById('search').classList.contains('show'))searchRender(document.getElementById('sInput').value);
  }
  function load(){
    initial=OTT.slice();mounted=true;
    if(!initial.length)return;
    function json(path){return fetch(path,{cache:'no-cache'}).then(function(r){return r.ok?r.json():null}).catch(function(){return null})}
    Promise.all([json('catalogue.json'),json('watchmode.json')]).then(function(pair){merge(pair[0],pair[1]||{})});
  }
  function poster(box,m,large){
    var options=[m.poster,m.art].filter(Boolean);
    if(trailer(m.trailer))options.push('https://i.ytimg.com/vi/'+m.trailer+'/hqdefault.jpg');
    if(!options.length)return;
    var img=document.createElement('img');img.alt='';img.decoding='async';img.referrerPolicy='no-referrer';
    if(!large)img.loading='lazy';
    img.onerror=function(){if(options.length)img.src=options.shift();else img.remove()};
    img.src=options.shift();box.appendChild(img);
  }
  function decorate(d,link,art,m){
    d.classList.add('film-tile');
    link.setAttribute('aria-label',m.name+' · '+ottInfo(m)+' · Details on '+m.provider);
    poster(art,m,false);
    if(m.score&&m.source==='IMDb'){
      var rating=node('span','film-score');rating.innerHTML=star;
      rating.appendChild(document.createTextNode(m.score));art.appendChild(rating);
    }
    link.appendChild(node('span','htile-nm',m.name));
  }
  function hide(){
    if(!active)return false;
    active=null;panel.hidden=true;panel.textContent='';
    if(dirty){if(TV)refreshTVHome();else renderHubRows()}
    if(previous&&previous.isConnected)previous.focus({preventScroll:true});
    return true;
  }
  function outside(url){
    window.open(url,'_blank','noopener,noreferrer');
  }
  function open(m){
    if(m.type==='Live TV'){openOtt(m);return}
    if(!panel){
      panel=node('div','');panel.id='film-panel';panel.setAttribute('role','dialog');
      panel.setAttribute('aria-labelledby','film-title');panel.setAttribute('aria-modal','true');
      panel.onclick=function(e){if(e.target===panel)hide()};
      document.body.appendChild(panel);
    }
    active=m;previous=document.activeElement;dirty=false;
    panel.textContent='';panel.hidden=false;panel.scrollTop=0;
    var sheet=node('div','film-sheet'),cover=node('div','film-cover',m.name),body=node('div','film-data');
    poster(cover,m,true);sheet.appendChild(cover);sheet.appendChild(body);panel.appendChild(sheet);
    body.appendChild(node('div','film-service',m.provider));
    var title=node('h2','',m.name);title.id='film-title';body.appendChild(title);
    body.appendChild(node('p','film-stats',[m.year,m.lang,m.type].filter(Boolean).join(' · ')));
    if(m.score){
      var rating=node('div','film-rating');rating.innerHTML=star;
      rating.appendChild(document.createTextNode(m.score+' / 10 · '+m.source));body.appendChild(rating);
    }
    if(m.cast&&m.cast.length){
      var cast=node('div','film-cast');cast.appendChild(node('b','','Cast'));
      cast.appendChild(document.createTextNode(m.cast.join(', ')));body.appendChild(cast);
    }
    var actions=node('div','film-actions');body.appendChild(actions);
    function action(label,cls,fn){var button=node('button',cls,label);button.onclick=fn;actions.appendChild(button);return button}
    var watch=action('Open on '+m.provider,'primary',function(){openOtt(m)});
    if(m.provider===XSTREAM&&needsXstreamUpdate){watch.disabled=true;watch.textContent='Update Aura to v2.5 or later to watch'}

    if(trailer(m.trailer)){
      var url='https://www.youtube.com/watch?v='+m.trailer;
      if(!NATIVE_APP)action(m.teaser?'Watch teaser':'Watch trailer','',function(){outside(url)});
      else {
        var copy=action(m.teaser?'Copy teaser link':'Copy trailer link','',function(){
          function showLink(){
            copy.hidden=true;
            var field=node('input','film-url');
            field.readOnly=true;field.value=url;field.setAttribute('aria-label','YouTube link');
            body.appendChild(field);field.focus();field.select();
          }
          try{navigator.clipboard.writeText(url).then(function(){copy.textContent='Link copied'},showLink)}
          catch(e){showLink()}
        });
      }
    }
    var save=action('','',function(){toggleOtt(m);dirty=true;labelSave()});
    function labelSave(){var saved=ottSaved.has(m.url);save.textContent=saved?'Saved':'Save';save.setAttribute('aria-pressed',String(saved))}
    labelSave();
    if(m.watchmode){
      var credit=node(NATIVE_APP?'span':'a','film-credit','Data from Watchmode.com');body.appendChild(credit);
      if(!NATIVE_APP){
        credit.href='https://www.watchmode.com/';
        credit.target='_blank';credit.rel='noopener noreferrer';
      }
    }
    var close=node('button','film-close','×');close.setAttribute('aria-label','Close details');close.onclick=hide;sheet.appendChild(close);
    (watch.disabled?save:watch).focus({preventScroll:true});
  }
  function key(e){
    if(!active)return false;
    var buttons=Array.from(panel.querySelectorAll('button:not(:disabled):not([hidden]),a,input'));
    var index=buttons.indexOf(document.activeElement);
    if(document.activeElement.tagName==='INPUT'&&(e.ctrlKey||e.metaKey))return true;
    if(e.key==='Escape'||e.key==='Backspace')hide();
    else if(e.key==='Enter'||e.key===' '){if(index>=0&&!e.repeat)buttons[index].click()}
    else if(e.key==='Tab'||/^Arrow/.test(e.key)){
      var direction=e.shiftKey||e.key==='ArrowUp'||e.key==='ArrowLeft'?-1:1;
      buttons[(index+direction+buttons.length)%buttons.length].focus();
    }
    e.preventDefault();return true;
  }
  return {load:load,open:open,hide:hide,key:key,decorate:decorate};
})();
