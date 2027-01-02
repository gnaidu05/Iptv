"""Run with Python Playwright and Chromium. No provider connections or credentials."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1] / 'webstb'
pw = sync_playwright().start()
b = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'))
errs = []
p = b.new_page(viewport={'width':1280,'height':720})
p.on('pageerror',lambda error:errs.append(str(error)))
def serve(route):
    prefix='https://local.test/'
    if route.request.url.startswith(prefix):
        path=(root/route.request.url[len(prefix):].split('?')[0]).resolve()
        if root in path.parents and path.is_file():
            return route.fulfill(path=path)
    return route.abort()
p.route('**/*',serve)
p.set_default_timeout(12000)
ev=p.evaluate
p.clock.install()
p.add_init_script("""localStorage.setItem('stb_hist','invalid');localStorage.setItem('stb_codecdead','{}');localStorage.setItem('stb_vol','90')""")
p.goto('https://local.test/index.html?tv=1')
p.wait_for_function("poweredOn&&OTT.some(m=>m.partner)")
ev("""()=>{
  window.counter=0;window.destroyed=0;
  window.AuraShell={};NATIVE_APP=true;
  window.Hls=class {
    static isSupported(){return true}
    static Events={MANIFEST_PARSED:'parsed',FRAG_BUFFERED:'frag',ERROR:'err'};
    static ErrorTypes={MEDIA_ERROR:'media'};
    constructor(config){counter++;this.config=config;this.handlers={};this.levels=[{height:480},{height:720},{height:1080}]}
    attachMedia(){} loadSource(url){} on(event,fn){this.handlers[event]=fn}
    destroy(){destroyed++}
    parsed(){this.handlers.parsed()}
    lost(code=503){this.handlers.err(null,{fatal:true,type:'network',response:{code}})}
    mediaError(){this.handlers.err(null,{fatal:true,type:'media'})}
    recoverMediaError(){window.mediaFix=true}
  };
  window.position=1;window.isPaused=false;
  Object.defineProperty(video,'currentTime',{configurable:true,get:()=>position})
  Object.defineProperty(video,'paused',{configurable:true,get:()=>isPaused})
  video.play=()=>Promise.resolve();
  window.isOnline=true;Object.defineProperty(navigator,'onLine',{get:()=>isOnline,configurable:true});
  window.nums=CH.filter(c=>!c.yt&&!c.geo&&!c.px).slice(0,10).map(c=>c.num);
  tvBarAct('browse');
}""")
info=ev("""()=>{
 let max=0,visits=0;
 for(let round=0;round<2;round++)for(let r=0;r<tvRows.length;r++){
    let row=tvRows[r];
    for(let i of [0,Math.floor(row.items.length/2),row.items.length-1,0]){
      tvFocus(r,i); visits++;
      if(!tvTileAt(r,i).classList.contains('sel')||+tvTileAt(r,i).dataset.i!==i)throw Error('TV row selection');
      max=Math.max(max,document.querySelectorAll('#tvrows [data-i]').length);
    }
 }
 return [visits,max,tvRows.length,health.settings.lite]
}""")
print('Rows [focus changes,peak tiles,row count,light]',info,flush=True)
assert info[1]<=36 and info[-1] is True
ev("playChannel(nums[0]);hls.parsed()")
assert ev("hls.config.maxBufferSize===8000000&&hls.autoLevelCapping===1")
ev("hls.lost()")
assert ev("pmsg.textContent.includes('1 of 2')&&counter===1&&destroyed===1")
p.clock.fast_forward(1600)
assert ev("counter===2")
ev("hls.parsed();hls.lost()")
assert ev("pmsg.textContent.includes('2 of 2')")
p.clock.fast_forward(4600)
ev("hls.lost()")
p.clock.fast_forward(20000)
assert ev("counter===3&&player.classList.contains('failed')")
print('PASS post-start recovery, retry cap and 720p limit',flush=True)
ev("pRetryBtn.click();hls.parsed()")
p.clock.fast_forward(16500)
assert ev("pmsg.textContent.includes('1 of 2')")
p.clock.fast_forward(1600)
ev("hls.parsed()")
for i in range(33):
 ev("position+=2")
 p.clock.fast_forward(2000)
ev('hls.lost()')
assert ev("pmsg.textContent.includes('1 of 2')")
ev("closePlayer();window.endCount=counter")
p.clock.fast_forward(10000)
assert ev("counter===endCount&&!inPlayer")
ev("playChannel(nums[1]);hls.parsed();isPaused=true")
p.clock.fast_forward(40000)
assert ev('!!hls')
ev("isPaused=false;isOnline=false;hls.lost()")
assert ev("pmsg.textContent.includes('Waiting')")
ev("isOnline=true;dispatchEvent(new Event('online'));hls.parsed()")
assert ev("currentNum===nums[1]&&pstatus.style.display==='none'")
ev("hls.lost(403);window.endCount=counter")
p.clock.fast_forward(15000)
assert ev("counter===endCount&&player.classList.contains('failed')")
print('PASS playback stall, prolonged play, close, pause, offline resume and terminal access error',flush=True)
ev("""()=>{
  closePlayer();
  for(let i=0;i<125;i++){
    playChannel(nums[i%10]);const old=hls;hls.parsed();
    playChannel(nums[(i+1)%10]);old.lost();old.parsed();
    hls.parsed();
  }
}""")
assert ev('counter===destroyed+1&&pstatus.style.display==="none"&&currentNum===nums[5]')
ev("hls.lost();playChannel(nums[2]);hls.parsed();window.endCount=counter")
p.clock.fast_forward(6000)
assert ev("counter===endCount&&currentNum===nums[2]")
# A moving clock can mask a dead video decoder. Arm only after real progress.
ev("""()=>{
  closePlayer();
  Object.defineProperties(video,{
    videoWidth:{configurable:true,get:()=>1280},videoHeight:{configurable:true,get:()=>720},
    seeking:{configurable:true,get:()=>window.fakeSeek||false}
  });
  window.framesShown=10;
  video.getVideoPlaybackQuality=()=>({totalVideoFrames:framesShown,droppedVideoFrames:0});
  playChannel(nums[0]);hls.parsed();
}""")
for i in range(11):
 ev("position+=2")
 p.clock.fast_forward(2000)
assert ev("!!hls") # Unsupported constant counter must not trigger recovery
ev("framesShown+=1;position+=2")
p.clock.fast_forward(2000)
for i in range(8):
 ev("position+=2")
 p.clock.fast_forward(2000)
assert ev("!hls&&pmsg.textContent.includes('1 of 2')")
ev("window.auraStability='Aura 2.9 · Android 11';closePlayer();openHelp();healthDetails.open=true")
p.wait_for_function("stability.textContent.includes('Picture frozen')&&stability.textContent.includes('Aura 2.9')")
ev("closeHelp();playChannel(nums[0]);hls.parsed();window.fakeSeek=true")
p.clock.fast_forward(2100)
p.clock.fast_forward(21000)
assert ev("!hls&&pmsg.textContent.includes('1 of 2')")
ev("fakeSeek=false;closePlayer()")
print('PASS moving clock with frozen frames, unsupported frame counter, local incident summary and stuck seek',flush=True)

ev("""()=>{
  tvRows[tvRow].items=nums.map(byNum);
  playChannel(nums[0]);hls.parsed();
  window.beforeScroll=counter;
  for(let i=0;i<37;i++)document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
}""")
assert ev("zapTarget===nums[7]&&!hls&&counter===beforeScroll&&!document.querySelector('#tvrows img')")
p.clock.fast_forward(300)
assert ev("currentNum===nums[7]&&hls&&counter===beforeScroll+1")
ev('hls.parsed();zap(-1);closePlayer()')
p.clock.fast_forward(500)
assert ev('!inPlayer&&!hls&&counter===beforeScroll+1&&document.querySelector("#tvrows [data-i]")!==null')
print('PASS 37 remote steps, one final stream, release Home artwork and cancel with Back',flush=True)
ev("closePlayer();openHelp();document.querySelector('[data-play-pref=auto]').click();closeHelp();playChannel(nums[0]);hls.parsed();hls.lost()")
assert ev("!health.settings.auto&&player.classList.contains('failed')&&counter===destroyed")
print('PASS 250 rapid switches, stale callbacks, one player, cancel pending retry, recovery opt-out',flush=True)
ev("""()=>{
 closePlayer();openHelp();
 window.hits=[];
 window.fetch=async (u,opt)=>{if(u==='epg.json')return new Response('{}');hits.push([u,opt.credentials]);return new Response(hits.length===2?'not a manifest':'#EXTM3U\\n#EXT-X-TARGETDURATION:6\\n#EXTINF:5', {status:200})};
 favs=new Set();watchHist=[]; healthDetails.open=true;checkNow.click();
}""")
p.wait_for_function('hits.length===5&&checkNote.textContent.includes("4 of 5")')
assert ev("hits.every(t=>t[0].startsWith('https://')&&t[0].includes('.m3u8')&&t[1]==='omit')&&healthList.innerText.includes('inconclusive')")
ev("""()=>{
 const c=CH.find(c=>!nums.includes(c.num)&&c.url&&c.url.includes('.m3u8')&&!c.px&&!c.vlc&&!c.geo&&c.url.startsWith('https://')&&!hits.some(t=>t[0]===c.url));
 favs.add(c.num);window.target=c.url;
}""")
p.clock.fast_forward(91000)
print('Check',ev('[hits.length, health.settings.checks, checkNote.textContent]'),flush=True);p.wait_for_function("hits.length>=6")
assert ev("hits[5][0]===target")
ev("document.querySelector('[data-play-pref=checks]').click();closeHelp()")
p.clock.fast_forward(990000)
assert ev("hits.length===6")
assert not errs,errs
print('PASS bounded public playlist checks, automatic favourites scan and opt-out',flush=True)
b.close();pw.stop()
