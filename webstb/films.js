// Only public pages from the curated catalogue can leave Aura.
var partners=(function(){
  var rules={
    'Netflix':[/^https:\/\/www\.netflix\.com\/in\/title\/\d{8}$/,'https://www.netflix.com/in/'],
    'Prime Video':[/^https:\/\/www\.primevideo\.com\/detail\/[A-Z0-9]{26}$/,'https://www.primevideo.com/'],
    'JioHotstar':[/^https:\/\/www\.hotstar\.com\/in\/movies\/[a-z0-9-]+\/\d{10}$/,'https://www.hotstar.com/in'],
    'Sun NXT':[/^https:\/\/www\.sunnxt\.com\/[a-z]+-movie-[a-z0-9-]+\/detail\/\d+$/,'https://www.sunnxt.com/'],
    'Aha':[/^https:\/\/www\.aha\.video\/movies?\/[a-z0-9-]+$/,'https://www.aha.video/']
  };
  var homes=new Map(),approved=new Map();
  function read(groups){
    var rows=[];
    if(!Array.isArray(groups))return rows;
    groups.forEach(function(g){
      if(!g||!Object.prototype.hasOwnProperty.call(rules,g.name)||!Array.isArray(g.titles))return;
      var rule=rules[g.name];
      if(g.url!==rule[1]||homes.has(g.name))return;
      var home={provider:g.name,url:g.url,partner:true};
      g.titles.forEach(function(row){
        if(!row||typeof row.name!=='string'||!row.name||typeof row.lang!=='string'||typeof row.url!=='string'||
          !/^tt\d{7,10}$/.test(row.id)||!rule[0].test(row.url)||approved.has(row.url)||
          ['Movie','Series'].indexOf(row.type)<0)return;
        var item={provider:g.name,url:row.url,partner:true,name:row.name,lang:row.lang,
          type:row.type,id:row.id,cast:row.cast,year:row.year};
        approved.set(row.url,g.name);rows.push(item);
      });
      if(rows.some(function(m){return m.provider===g.name})){
        homes.set(g.name,home);approved.set(home.url,g.name);
      }
    });
    return rows;
  }
  function valid(m){return !!m&&approved.has(m.url)&&approved.get(m.url)===m.provider}
  function names(){return Array.from(homes.keys())}
  function copyOnly(){return NATIVE_APP&&!(window.AuraPartners&&typeof window.AuraPartners.postMessage==='function')}
  // Store only the user's choice of app or browser. Sign-in status belongs to the provider.
  var browserChoices=new Set();
  try{browserChoices=new Set(JSON.parse(localStorage.getItem('aura_provider_tabs')||'[]'))}catch(e){}
  function hasTabs(){return !!(NATIVE_APP&&!TV&&window.AuraProviderBrowser&&typeof window.AuraProviderBrowser.postMessage==='function')}
  function inBrowser(name){return hasTabs()&&browserChoices.has(name)}
  function account(name,useBrowser){
    var m=homes.get(name);
    if(!m||!valid(m))return;
    if(!NATIVE_APP){
      var login=m.url;
      if(name==='Netflix')login='https://www.netflix.com/login';
      if(name==='Prime Video')login='https://www.primevideo.com/auth-redirect?returnUrl=%2F%3Fref_%3Datv_unknown&signin=1';
      window.open(login,'_blank','noopener,noreferrer');
      return;
    }
    if(hasTabs()){
      if(useBrowser)browserChoices.add(name);else browserChoices.delete(name);
      try{localStorage.setItem('aura_provider_tabs',JSON.stringify(Array.from(browserChoices)))}catch(e){}
    }
    if(inBrowser(name)){window.AuraProviderBrowser.postMessage('signin:'+m.url);return}
    launch(m);
  }
  function launch(m){
    if(!valid(m))return;
    if(!NATIVE_APP){window.open(m.url,'_blank','noopener,noreferrer');return}
    if(inBrowser(m.provider)){window.AuraProviderBrowser.postMessage(m.url);return}
    if(!copyOnly()){window.AuraPartners.postMessage(m.url);return}
    function manual(){window.prompt('Copy this '+m.provider+' link',m.url)}
    try{navigator.clipboard.writeText(m.url).then(function(){toast(m.provider+' link copied')},manual)}
    catch(e){manual()}
  }
  function filters(container){
    if(!homes.size)return;
    var bar=document.createElement('div');
    bar.className='partner-filters';bar.setAttribute('role','group');bar.setAttribute('aria-label','Filter by service');
    var signIn=document.createElement('button');
    signIn.className='partner-login';signIn.textContent='Sign in';signIn.setAttribute('aria-haspopup','dialog');
    signIn.onclick=films.accounts;bar.appendChild(signIn);
    [''].concat(names(),[XSTREAM,'ZEE5','Sony LIV']).forEach(function(name){
      var b=document.createElement('button');
      b.textContent=name===XSTREAM?'Airtel':name||'All';
      b.setAttribute('aria-pressed',String(partners.filter===name));
      b.onclick=function(){
        if(partners.filter===name)return;
        partners.filter=name;renderHubRows();
        var active=container.querySelector('.partner-filters [aria-pressed=true]');
        active.focus({preventScroll:true});active.scrollIntoView({block:'nearest',inline:'nearest'});
      };
      bar.appendChild(b);
    });
    container.appendChild(bar);
    var selected=bar.querySelector('[aria-pressed=true]');
    if(partners.filter&&selected)bar.scrollLeft=Math.max(0,selected.offsetLeft-bar.offsetLeft-30);
  }
  function heading(h,name){
    if(!homes.has(name))return;
    var link=document.createElement('button');
    link.className='service-link';link.textContent=copyOnly()?'Copy link':'Open';
    link.setAttribute('aria-label',(copyOnly()?'Copy link for ':'Open ')+name+' home');
    link.onclick=function(){launch(homes.get(name))};h.appendChild(link);
  }
  return {domain:function(name){return new URL(homes.get(name).url).hostname.replace(/^www[.]/,'')},account:account,hasTabs:hasTabs,inBrowser:inBrowser,read:read,valid:valid,launch:launch,names:names,filter:'',filters:filters,heading:heading,copyOnly:copyOnly};
})();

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
    enrich(m,m.id&&supplement[m.id]);
  }
  function enrich(m,w){
    if(w&&Number.isInteger(w.at)&&w.at<=Date.now()/1000+3600&&Date.now()/1000-w.at<28*86400){
      if(!m.score&&score(w.rating)){m.score=score(w.rating);m.source='Watchmode';m.watchmode=true}
      if(!m.cast.length&&actors(w.cast).length){m.cast=actors(w.cast);m.watchmode=true}
      if(!m.trailer&&trailer(w.trailer)){m.trailer=w.trailer;m.watchmode=true}
    }
  }
  function merge(data,extras,groups){
    var fresh=partners.read(groups);
    if(!data||!Array.isArray(data.titles)||!Array.isArray(data.movies))data={titles:[],movies:[]};
    if(!initial.length)return;
    var base=new Map(data.titles.filter(Boolean).map(function(t){return [t.name,t]}));
    var seen=new Set(initial.map(function(m){return m.url}));
    initial.forEach(function(m){if(m.type!=='Live TV'&&base.has(m.name))metadata(m,base.get(m.name),extras)});
    var details=new Map(data.titles.filter(Boolean).map(function(t){return [t.id,t]}));
    fresh.forEach(function(m){
      var entry=details.get(m.id)||m;
      metadata(m,entry,extras);
      if(!m.poster)m.poster='https://images.metahub.space/poster/medium/'+m.id+'/img';
    });
    data.movies.slice(0,100).forEach(function(row){
      if(!row||row.type!=='Movie'||row.provider!==XSTREAM||!validOtt(row)||seen.has(row.url)||
         typeof row.name!=='string'||row.name.length>90||typeof row.lang!=='string')return;
      var m={name:row.name,type:'Movie',lang:row.lang,provider:XSTREAM,url:row.url,automatic:true};
      metadata(m,row,extras);seen.add(m.url);fresh.push(m);
    });
    OTT=initial.concat(fresh);
    if(!mounted||active)return;
    if(TV&&(tvOtt||tvFavView||(!tvBrowse&&!tvJio&&window.personal)))refreshTVHome();
    if(!TV&&(hubTab==='ott'||hubFavView||(hubTab==='home'&&window.personal)))renderHubRows();
    if(document.getElementById('search').classList.contains('show'))searchRender(document.getElementById('sInput').value);
  }
  var seeded=false;
  function seed(){
    var data=document.getElementById('tvLibrary');
    if(!data||seeded||!OTT.length)return;
    try{
      var local=JSON.parse(data.textContent);
      initial=OTT.slice();
      merge(local[0],{},local[1]);
      seeded=true;
    }catch(_){seeded=false}finally{data.remove()}
  }
  function load(){
    if(!seeded)initial=OTT.slice();
    mounted=true;
    if(!initial.length)return;
    function json(path){return fetch(path,{cache:'no-cache'}).then(function(r){return r.ok?r.json():null}).catch(function(){return null})}
    if(seeded){
      // Apply optional metadata in place without rebuilding the focused row.
      json('watchmode.json').then(function(supplement){
        if(!supplement)return;
        OTT.forEach(function(m){if(m.id)enrich(m,supplement[m.id])});
      });
      return;
    }
    Promise.all([json('catalogue.json'),json('watchmode.json'),json('partners/partners.json')]).then(function(pair){merge(pair[0],pair[1]||{},pair[2])});
  }
  function poster(box,m,large){
    var options=[m.poster,m.art].filter(Boolean);
    if(trailer(m.trailer))options.push('https://i.ytimg.com/vi/'+m.trailer+'/hqdefault.jpg');
    if(!options.length)return;
    var img=document.createElement('img');img.alt='';img.decoding='async';img.referrerPolicy='no-referrer';
    if(!large)img.loading='lazy';
    img.onerror=function(){if(!img.isConnected)return;if(options.length)img.src=options.shift();else img.remove()};
    if(!large&&TV&&window.health&&health.settings.lite&&box.classList.contains('ott-art'))
      img.dataset.src=options.shift();
    else img.src=options.shift();
    box.appendChild(img);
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
  function begin(m){
    if(!panel){
      panel=node('div','');panel.id='film-panel';panel.setAttribute('role','dialog');
      panel.setAttribute('aria-labelledby','film-title');panel.setAttribute('aria-modal','true');
      panel.onclick=function(e){if(e.target===panel)hide()};
      document.body.appendChild(panel);
    }
    active=m;previous=document.activeElement;dirty=false;
    panel.textContent='';panel.hidden=false;panel.scrollTop=0;
  }
  function accounts(){
    if(!partners.names().length)return;
    begin({accounts:true});
    var box=node('div','film-sheet provider-sheet'),title=node('h2','','Sign in to a service');
    title.id='film-title';box.appendChild(title);panel.appendChild(box);
    var hint=partners.copyOnly()?'Copy a service link, then sign in using your browser.':
      partners.hasTabs()?'Choose where to sign in and open titles for each service.':
      NATIVE_APP?'Choose a service and sign in through its app or website.':
      'Choose a service. Sign in on its website, then return to Aura.';
    box.appendChild(node('p','account-intro',hint));
    var browser=partners.hasTabs();
    if(partners.hasTabs()){
      var mode=node('div','account-mode');
      var web=node('button','','Browser'),app=node('button','','App');
      function choose(on){
        browser=on;web.setAttribute('aria-pressed',String(on));app.setAttribute('aria-pressed',String(!on));
      }
      web.onclick=function(){choose(true)};app.onclick=function(){choose(false)};
      mode.appendChild(web);mode.appendChild(app);box.appendChild(mode);choose(true);
    }
    partners.names().forEach(function(name){
      var link=node('button','account-row'),text=node('span',''),nameNode=node('b','',name);
      text.appendChild(nameNode);
      text.appendChild(node('small','',partners.domain(name)));
      var action=node('span','account-action',partners.copyOnly()?'Copy link':'Open');
      link.setAttribute('aria-label',action.textContent+' · '+name);
      link.appendChild(text);link.appendChild(action);
      link.onclick=function(){partners.account(name,browser)};
      box.appendChild(link);
    });
    box.appendChild(node('p','account-privacy','Your sign-in stays with the service. Aura cannot check your subscription or sign you out.'));
    var close=node('button','film-close','×');close.setAttribute('aria-label','Close sign-in options');close.onclick=hide;box.appendChild(close);
    box.querySelector('.account-row').focus({preventScroll:true});
  }
  function open(m){
    if(m.type==='Live TV'){openOtt(m);return}
    begin(m);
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
    function serviceButton(item,cls){
      var label=(item.partner&&partners.copyOnly()?'Copy link for ':'Open on ')+item.provider;
      if(item.partner&&partners.inBrowser(item.provider))label='Open '+item.provider+' in browser';
      return action(label,cls,function(){dirty=true;openOtt(item)});
    }
    var watch=serviceButton(m,'primary');
    if(m.id)OTT.filter(function(other){
      return other.id===m.id&&other.provider!==m.provider&&(m.partner||other.partner);
    }).forEach(function(other){serviceButton(other,'alternate')});
    if(m.provider===XSTREAM&&needsXstreamUpdate){watch.disabled=true;watch.textContent='Update Aura to v2.5 or later to watch'}
    if(m.partner&&partners.copyOnly())body.appendChild(node('p','film-credit','Paste the link into a browser or find this title in '+m.provider+'.'));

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
  return {accounts:accounts,seed:seed,load:load,open:open,hide:hide,key:key,decorate:decorate};
})();
