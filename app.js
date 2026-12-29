'use strict';
// The app never shows a title, artist or cover: it only knows card codes and track ids.
// Every household uses its own Spotify Client ID, stored only on its own phone.
const $=id=>document.getElementById(id), P='vinylking.', LS=new Proxy({},{get:(_,k)=>k==='removeItem'?n=>localStorage.removeItem(P+n):localStorage.getItem(P+k)??undefined,set:(_,k,v)=>(localStorage.setItem(P+k,v),true)}), API='https://api.spotify.com/v1';
const REDIRECT=location.origin+location.pathname.replace(/index\.html$/,'');
const SCOPE='streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state';
let player=null, localId=null, stream=null, cur=null, playing=false, pos=0, dur=0, stamp=0, msgT, playSeq=0, heard=false;

const show=s=>{document.querySelectorAll('section').forEach(e=>e.hidden=e.id!=='s-'+s); if(s!=='scan')stopCam();};
const say=(t,ms=6000)=>{$('msg').textContent=t;$('msg').hidden=false;clearTimeout(msgT);msgT=setTimeout(()=>$('msg').hidden=true,ms);};
const out=()=>JSON.parse(LS.out||'{"id":"local","name":"This phone"}');

// ---- setup
const findId=t=>(String(t).match(/(?:^|[^0-9a-f])([0-9a-f]{32})(?![0-9a-f])/i)||[])[1]?.toLowerCase()||'';
function setup(){ $('uri').textContent=REDIRECT; $('cid').value=LS.cid||''; check(); show('setup'); }
function check(){
  const v=$('cid').value.trim(), id=findId(v); $('login').disabled=!id;
  $('cidmsg').textContent=id?'Looks good. Now log in below.':v?'That is not a Client ID. It has exactly 32 letters and numbers.':'';
  if(id&&id!==v) $('cid').value=id;
  return id;
}
async function copyText(t,done){ try{ await navigator.clipboard.writeText(t); say(done); return true; }catch{ say('Press and hold the text to copy it.'); return false; } }
async function share(){
  const url=REDIRECT+'#id='+LS.cid;
  if(navigator.share){ try{ await navigator.share({title:APP_NAME,url}); return; }catch(e){ if(e.name==='AbortError') return; } }
  copyText(url,'Link copied. Open it on the other phone.');
}
// ---- login (PKCE, no client secret)
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function login(){
  const id=check(); if(!id) return; if(LS.cid!==id){ clearLogin(); LS.cid=id; }
  const v=b64(crypto.getRandomValues(new Uint8Array(48))), st=b64(crypto.getRandomValues(new Uint8Array(12)));
  LS.verifier=v; LS.state=st;
  const ch=b64(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)));
  location.href='https://accounts.spotify.com/authorize?'+new URLSearchParams({client_id:LS.cid,response_type:'code',redirect_uri:REDIRECT,scope:SCOPE,state:st,code_challenge_method:'S256',code_challenge:ch});
}
async function tokenReq(p){
  const r=await fetch('https://accounts.spotify.com/api/token',{method:'POST',body:new URLSearchParams({client_id:LS.cid,...p})});
  if(!r.ok){const e=new Error('token');e.status=r.status;throw e;}
  const j=await r.json(); LS.tok=j.access_token; LS.exp=Date.now()+(j.expires_in-120)*1000; if(j.refresh_token)LS.ref=j.refresh_token; return j.access_token;
}
let refreshing=null;
async function token(){
  if(LS.tok&&Date.now()<+LS.exp) return LS.tok;
  if(!LS.ref) throw new Error('login');
  refreshing??=tokenReq({grant_type:'refresh_token',refresh_token:LS.ref}).catch(e=>{ if(e.status===400||e.status===401){logout();} throw e;}).finally(()=>refreshing=null);
  return refreshing;
}
const clearLogin=()=>['tok','exp','ref','verifier','state'].forEach(k=>LS.removeItem(k));
function logout(){ stop(); clearLogin(); player?.disconnect(); player=null; localId=null; setup(); }
async function api(path,method='GET',body){
  const r=await fetch(API+path,{method,headers:{Authorization:'Bearer '+await token(),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(r.status===204||r.status===202) return null;
  const t=await r.text(); let j=null; try{j=JSON.parse(t)}catch{}
  if(!r.ok){const e=new Error(j?.error?.message||'error');e.status=r.status;e.reason=j?.error?.reason;throw e;}
  return j;
}

// ---- built-in player
function loadSDK(){
  if(window.Spotify) return window.onSpotifyWebPlaybackSDKReady();
  if(document.getElementById('sdk')) return;
  const s=document.createElement('script'); s.id='sdk'; s.src='https://sdk.scdn.co/spotify-player.js'; document.head.append(s);
}
window.onSpotifyWebPlaybackSDKReady=()=>{
  player=new Spotify.Player({name:APP_NAME,getOAuthToken:cb=>token().then(cb).catch(()=>{}),volume:1});
  player.addListener('ready',({device_id})=>{localId=device_id;});
  player.addListener('not_ready',()=>{localId=null;});
  player.addListener('player_state_changed',s=>{
    if(!s||out().id!=='local'||!cur) return;
    pos=s.position; dur=s.duration; stamp=Date.now(); setPlaying(!s.paused); if(!s.paused) heard=true;
  });
  player.addListener('autoplay_failed',()=>needTap());
  player.addListener('initialization_error',()=>say('This browser cannot play the music itself. Pick another device in Settings.'));
  player.addListener('authentication_error',()=>say('Spotify did not accept the login. Log out in Settings and try again.'));
  player.addListener('account_error',()=>say('You need Spotify Premium for this.'));
  player.connect();
};
// iPhones may refuse to start sound without a tap: ask for one instead of looking stuck
function needTap(){ if(!cur) return; setPlaying(false); $('time').textContent='Tap to play'; }
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function deviceId(){
  const o=out(); if(o.id!=='local') return o.id;
  for(let i=0;i<40&&!localId;i++) await wait(200);
  if(!localId) throw Object.assign(new Error('nodev'),{nodev:true});
  return localId;
}
async function play(code){
  const seq=++playSeq; cur=code; heard=false; pos=0; dur=0; stamp=Date.now(); setPlaying(false); show('play'); $('time').textContent='Starting…';
  try{
    const id=await deviceId(), body={uris:['spotify:track:'+CARDS[code]],position_ms:0};
    for(let i=0;;i++){
      if(seq!==playSeq) return;
      try{ await api('/me/player/play?device_id='+encodeURIComponent(id),'PUT',body); break; }
      catch(e){ if(i<2&&(e.status===404||e.status>=500)){await wait(900);continue;} throw e; }
    }
    if(seq!==playSeq) return;
    if(out().id==='local'){ for(let i=0;i<15&&!heard;i++) await wait(200); if(seq===playSeq&&!heard) needTap(); return; }
    pos=0; stamp=Date.now(); setPlaying(true);
    api('/me/player/repeat?state=off&device_id='+encodeURIComponent(id),'PUT').catch(()=>{});
  }catch(e){ if(seq===playSeq){setPlaying(false); $('time').textContent=''; explain(e);} }
}
function explain(e){
  if(e.message==='login') return logout();
  if(e.nodev) return say('The player did not start. Try again, or pick another device in Settings.',9000);
  if(e.status===404) return say('That device is not available. Open Spotify on it, or pick another one in Settings.',9000);
  if(e.status===403) return say(e.reason==='PREMIUM_REQUIRED'?'You need Spotify Premium for this.':'Spotify said no. Log in with the account that made the key, or add this account under User Management on the Spotify page.',9000);
  if(e.status===429) return say('Too many requests. Wait a minute and try again.');
  say('Could not start the song. Is the internet working?');
}
function setPlaying(p){playing=p;$('disc').classList.toggle('paused',!p);$('toggle').setAttribute('aria-label',p?'Pause':'Play');}
async function toggle(){
  try{
    if(out().id==='local'&&player){ await player.activateElement?.(); if(!heard&&!dur) return play(cur); await player.togglePlay(); return; }
    const id=encodeURIComponent(out().id); pos=now(); stamp=Date.now();
    if(playing){setPlaying(false); await api('/me/player/pause?device_id='+id,'PUT');}
    else{setPlaying(true); await api('/me/player/play?device_id='+id,'PUT');}
  }catch(e){explain(e);}
}
async function stop(){
  playSeq++; if(!cur) return; cur=null;
  try{ if(out().id==='local') await player?.pause(); else if(playing) await api('/me/player/pause?device_id='+encodeURIComponent(out().id),'PUT'); }catch{}
  setPlaying(false);
}
const now=()=>playing?pos+Date.now()-stamp:pos;
setInterval(()=>{ if(!cur||(!playing&&!pos)) return; const s=Math.floor(now()/1000); $('time').textContent=Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); },500);

// ---- camera
async function scan(){
  player?.activateElement?.(); // iPhone: sound has to be unlocked by a tap
  stop(); show('scan');
  try{ stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment',width:{ideal:1280},height:{ideal:720}},audio:false}); }
  catch{ show('home'); return say('No camera access. Allow it in your browser settings.'); }
  if($('s-scan').hidden) return stopCam();
  const v=$('video'); v.srcObject=stream; await v.play().catch(()=>{});
  const cv=document.createElement('canvas'), cx=cv.getContext('2d',{willReadFrequently:true}); let last=0, bad=0, big=false;
  const tick=t=>{
    if(!stream) return;
    if(t-last>110&&v.videoWidth){ last=t;
      const n=Math.min(v.videoWidth,v.videoHeight), z=Math.min(n,(big=!big)?600:400); cv.width=cv.height=z;
      cx.drawImage(v,(v.videoWidth-n)/2,(v.videoHeight-n)/2,n,n,0,0,z,z);
      const c=readCard(cx.getImageData(0,0,z,z).data,z,jsQR);
      if(c){ if(Object.hasOwn(CARDS,c)){ navigator.vibrate?.(60); stopCam(); play(c); return; } if(Date.now()-bad>4000){bad=Date.now();say('This card is not from this deck.',3000);} }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function stopCam(){ stream?.getTracks().forEach(t=>t.stop()); stream=null; $('video').srcObject=null; }

// ---- settings
async function devices(){
  show('dev'); const box=$('devs'); box.replaceChildren();
  const add=(id,name)=>{const b=document.createElement('button'); b.textContent=name; b.setAttribute('aria-pressed',String(out().id===id));
    b.onclick=()=>{LS.out=JSON.stringify({id,name}); box.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));}; box.append(b);};
  add('local','This phone');
  try{ const j=await api('/me/player/devices'); for(const d of j.devices) if(d.id&&d.id!==localId&&!d.is_restricted) add(d.id,d.name); }catch(e){explain(e);}
}
function home(){ $('outline').textContent='Plays on: '+out().name; show('home'); }

$('login').onclick=login; $('scan').onclick=scan; $('next').onclick=scan; $('cancel').onclick=home; $('toggle').onclick=toggle;
$('restart').onclick=()=>{player?.activateElement?.(); play(cur);}; $('pick').onclick=devices; $('refresh').onclick=devices; $('back').onclick=home; $('logout').onclick=logout;
$('cid').oninput=check; $('copy').onclick=()=>copyText(REDIRECT,'Address copied.'); $('open').onclick=()=>{copyText(REDIRECT,'Address copied. Paste it into Redirect URI.');}; $('share').onclick=share; $('reset').onclick=()=>{ LS.removeItem('cid'); logout(); };
(async()=>{
  const shared=location.hash.startsWith('#id=')&&findId(location.hash.slice(4));
  if(location.hash) history.replaceState(null,'',REDIRECT+location.search);
  if(shared&&!LS.ref) LS.cid=shared;
  const p=new URLSearchParams(location.search);
  if(p.has('code')||p.has('error')){
    history.replaceState(null,'',REDIRECT);
    if(p.get('code')&&p.get('state')===LS.state){ try{ await tokenReq({grant_type:'authorization_code',code:p.get('code'),redirect_uri:REDIRECT,code_verifier:LS.verifier}); }catch{ say('Login did not work. Check the Client ID and try again.'); } }
    else say('Login was cancelled.');
    LS.removeItem('verifier'); LS.removeItem('state');
  }
  if(!LS.ref||!LS.cid) return setup();
  loadSDK(); home();
})();
