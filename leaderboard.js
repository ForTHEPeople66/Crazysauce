/* Sauce Boss online leaderboard.
   - Settings come from leaderboard-data.json; scores/accounts live in a Google Sheet via the Apps Script in Code.gs.
   - All tabs are fetched in ONE request while the loading screen plays, then cached, so switching tabs is instant.
   - Anything that fails gets an error code (shown to the player) and is reported to the "Errors" tab of the sheet.
   Login: the player types a username. The sheet script makes a 12-character code from the username (the same name always
   gives the same code), saves it in the Access tab and in the Users tab next to the account, and that code is the device
   pass for one week. Every request to the sheet must carry the pass (it only works on the device it was made for).
   Error codes:
     CFG-101  leaderboard-data.json could not be loaded
     GATE-101 / GATE-102  login check: server unreachable / unexpected reply
     GATE-103  the sheet script is an old version without the username login; nothing was sent and nothing is locked
     GATE-401  the pass ran out (it lasts one week), was revoked, or is not for this device: reload the game and log in with your username again
     LB-101   scores request failed (network / HTTP)
     LB-102   scores reply not understood (old Code.gs deployed?)
     AUTH-101 / AUTH-102   sign-in server unreachable / unexpected reply
     SUB-101 / SUB-102 / SUB-103   posting a score: unreachable / unexpected reply / server refused
     (posting uses a ticket staged at the last tender, then one fast 'commit' after the loss)
     MUS-201  music could not load from any source (reported by the game)
   Exposes window.SauceLB. No dependencies. */
(function(){
'use strict';

var DEFAULTS={
  backend:{type:'google-sheets',url:''},
  limit:20,nameMaxLength:12,
  boards:[
    {id:'normal',label:'Normal',mode:'normal',sortBy:'score',unit:'pts'},
    {id:'infinite',label:'Infinite',mode:'infinite',sortBy:'score',unit:'pts'},
    {id:'dips',label:'Dips',mode:null,sortBy:'dips',unit:'dips'},
    {id:'cash',label:'Money',mode:null,sortBy:'cash',unit:'$'}
  ],
  entries:[]
};
var CFG_CACHE='sauceboss-cfg';
var NAME_KEY='sauceboss-lbname',TOKEN_KEY='sauceboss-lbtoken',SKIP_KEY='sauceboss-lbskip';
var FRESH_MS=60000; /* cached boards younger than this are shown without asking the server again */
var cfg=DEFAULTS,ready=null,cfgErr='',lastErr='',cache={},allP=null;

function settle(){try{if(window.sbSettle)window.sbSettle('lb');}catch(e){}}

function load(){
  if(ready)return ready;
  ready=fetch('leaderboard-data.json',{cache:'no-store'})
    .then(function(r){if(!r.ok)throw new Error('http '+r.status);return r.json();})
    .then(function(j){
      cfg=Object.assign({},DEFAULTS,j,{backend:Object.assign({},DEFAULTS.backend,j.backend||{})});
      store(CFG_CACHE,JSON.stringify(j)); /* remembered for next time */
    })
    .catch(function(e){
      var cached=read(CFG_CACHE),j=null;
      try{j=cached?JSON.parse(cached):null;}catch(x){j=null;}
      if(j){cfg=Object.assign({},DEFAULTS,j,{backend:Object.assign({},DEFAULTS.backend,j.backend||{})});return;} /* use the remembered settings */
      cfg=DEFAULTS;cfgErr='CFG-101';report('CFG-101',String(e&&e.message||e));
    })
    .then(function(){
      if(online()&&gateOk())startBackground();
      else settle(); /* nothing to load until the player has logged in */
    });
  return ready;
}

/* Everything that talks to the sheet, started once the player has logged in. */
var bgStarted=false;
function startBackground(){
  fetchAll().then(settle); /* every leaderboard tab in one request */
  if(bgStarted)return; /* timers start once, even if the gate is passed again in the same visit */
  bgStarted=true;
  setTimeout(function(){flush();flushMoney();},2500); /* send anything that could not be sent last time */
  setTimeout(checkGrants,3000); /* gifts from the sheet's Admin tab */
  startGrantPolling();
  warm();
}
function afterGate(){startBackground();}

function online(){return !!(cfg.backend&&cfg.backend.url);}

function store(k,v){try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);}catch(e){}}
function read(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}
function getName(){return read(NAME_KEY);}
function loggedIn(){return !!(read(NAME_KEY)&&read(TOKEN_KEY));}
function logout(){store(NAME_KEY,null);store(TOKEN_KEY,null);}
function skipped(){return read(SKIP_KEY)==='1';}
function setSkipped(v){store(SKIP_KEY,v?'1':null);}

/* ---- login and device pass ---- */
var GATE_KEY='sauceboss-gate',GATE_EXP_KEY='sauceboss-gate-exp',DEV_KEY='sauceboss-dev';
var gateNoted=0,gateHandler=null;
/* The device id is made once per browser. The login code only works on the device it was made for. */
function devId(){
  var d=read(DEV_KEY);
  if(!d){
    var a='ABCDEFGHJKMNPQRSTUVWXYZ23456789',o='';
    for(var i=0;i<8;i++)o+=a.charAt(Math.floor(Math.random()*a.length));
    d=o+newId()+newId();
    store(DEV_KEY,d);
  }
  return d;
}
function deviceShort(){var d=devId().slice(0,8).toUpperCase();return d.slice(0,4)+'-'+d.slice(4);}
function gateExp(){return Number(read(GATE_EXP_KEY))||0;}
function gateOk(){return !!read(GATE_KEY)&&(Number(read(GATE_EXP_KEY))||0)>Date.now();}
function gateToken(){return gateOk()?read(GATE_KEY):'';}
function gateLockedUntil(){return 0;} /* kept for older game code: the username login has no lock */
function onGateNeeded(fn){gateHandler=fn;}
function notifyGate(){ /* tells the game to show the login screen again (at most every 4 seconds) */
  var now=Date.now();
  if(gateHandler&&now-gateNoted>4000){gateNoted=now;try{gateHandler();}catch(e){}}
}
function gateLose(){store(GATE_KEY,null);store(GATE_EXP_KEY,null);notifyGate();}

/* POST JSON as text/plain so the browser skips the CORS preflight that Apps Script can't answer.
   Never rejects: resolves the parsed reply, or {ok:false,reason:'net'|'bad-reply'|'gate',raw}.
   Every request except the gate check itself carries the pass; without one nothing is sent. */
function call(body){
  if(body.action!=='gate'){
    var tk=gateToken();
    if(!tk){notifyGate();return Promise.resolve({ok:false,reason:'gate'});}
    body.gate=tk;
    body.dev=devId(); /* the pass only works on the device it was made for */
  }
  return fetch(cfg.backend.url,{method:'POST',keepalive:true,headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(body)})
    .then(function(r){return r.text();})
    .then(function(t){try{return JSON.parse(t);}catch(e){return {ok:false,reason:'bad-reply',raw:String(t).slice(0,80)};}},
          function(err){return {ok:false,reason:'net',raw:String(err&&err.message||err)};})
    .then(function(j){if(j&&j.reason==='gate'&&body.action!=='gate')gateLose();return j;});
}

/* Asks the sheet script for its ping and says whether it knows the username login. An old script has no
   "login" flag. A good answer is kept for this page visit; any other answer is asked again next time, so
   deploying the new script works without a reload. */
var scriptP=null;
function scriptLogin(){
  if(scriptP)return scriptP;
  var url=cfg.backend.url+(cfg.backend.url.indexOf('?')<0?'?':'&')+'ping=1&t='+Date.now();
  scriptP=probe(url).then(function(r){
    if(r.state==='blocked')return 'blocked';
    if(r.state!=='json'||!r.j||!r.j.ok)return 'bad';
    return r.j.login==='username-code'?'ok':'old';
  });
  return scriptP;
}

/* Logs in with a username. Resolves {ok:true}, or {ok:false,msg}. The sheet makes a 12-character code from the
   username and that code is the device pass. A second call while one is on its way shares the same request.
   Before anything is sent, the ping reply is checked: an old sheet script would treat the username as a wrong
   owner code and lock the device for 10 minutes, so with an old script no gate request is sent at all. */
var gateP=null;
function gateTry(name){
  if(gateP)return gateP;
  gateP=load().then(function(){
    if(!online())return {ok:true}; /* nothing to protect */
    if(gateOk())return {ok:true}; /* already logged in (for example by the key script check) */
    name=String(name||'').replace(/\s+/g,' ').trim();
    if(!name)return {ok:false,msg:'Enter your username.'};
    return scriptLogin().then(function(state){
      if(state==='ok')return call({action:'gate',dev:devId(),name:name}).then(function(j){
        if(j&&j.ok&&j.token){store(GATE_KEY,j.token);store(GATE_EXP_KEY,String(Date.now()+(Number(j.ttl)||3600000)));return {ok:true};}
        if(gateOk())return {ok:true}; /* a pass arrived from another reply */
        return {ok:false,msg:explain(j,'GATE')};
      });
      scriptP=null; /* not a good answer: check again on the next try */
      if(state==='old')return {ok:false,msg:explain({reason:'old-script'},'GATE')};
      if(state==='bad')return {ok:false,msg:explain({reason:'bad-reply',raw:'ping'},'GATE')};
      return {ok:false,msg:explain({reason:'net'},'GATE')};
    });
  }).then(function(r){gateP=null;return r;},function(e){gateP=null;throw e;});
  return gateP;
}

/* ---- connection test: says in plain words which part is wrong ---- */
function probe(url){
  return fetch(url,{cache:'no-store'}).then(function(r){return r.text();}).then(
    function(t){try{return {state:'json',j:JSON.parse(t)};}catch(e){return {state:'html'};}},
    function(){return {state:'blocked'};});
}
function diagnose(){
  return load().then(function(){
    var out=[],sheet=cfg.backend&&cfg.backend.url,key=cfg.keyUrl;
    function add(ok,text){out.push({ok:ok,text:text});}
    if(cfgErr)add(false,'The settings file (leaderboard-data.json) could not be loaded. Upload it next to index.html.');
    if(!sheet)add(false,'Sheet script: "backend" > "url" is empty in leaderboard-data.json.');
    var first=sheet?probe(sheet+(sheet.indexOf('?')<0?'?':'&')+'ping=1&t='+Date.now()):Promise.resolve(null);
    return first.then(function(r){
      if(r){
        if(r.state==='blocked')add(false,'Sheet script: the browser could not reach it. Check that the address in leaderboard-data.json is the one ending in /exec, that the script is deployed with Execute as: Me and Who has access: Anyone (anything else causes exactly this), and that no ad blocker blocks script.google.com.');
        else if(r.state==='html')add(false,'Sheet script: it answered with a web page, not data. Deploy it as a Web app with Who has access: Anyone and use the address that ends in /exec.');
        else if(!(r.j.version>=21))add(false,'Sheet script: it answers, but it is an old version ('+(r.j.version||'?')+'). Paste the newest Code.gs and deploy a new version.');
        else if(r.j.login!=='username-code')add(false,'Sheet script: it is an OLD version without the username login (error GATE-103). Paste the new backend/Code.gs into the spreadsheet script and deploy a new version. Players cannot log in until then.');
        else add(true,'Sheet script: OK (version '+r.j.version+'), username login is available.');
      }
      if(!key){add(false,'Key script: "keyUrl" is empty in leaderboard-data.json.');return out;}
      return probe(key+(key.indexOf('?')<0?'?':'&')+'t='+Date.now()).then(function(k){
        if(k.state==='blocked'){add(false,'Key script: the browser could not reach it. Check the address in "keyUrl" and that the key script is deployed with Who has access: Anyone.');return out;}
        if(k.state==='html'){add(false,'Key script: it answered with a web page, not data. Deploy it as a Web app with Who has access: Anyone and use the address ending in /exec.');return out;}
        add(k.j.open!==false,'Key script: '+(k.j.open===false?'it answers, but the game is CLOSED (GAME_OPEN is false).':'OK (version '+k.j.version+').'));
        return probe(key+(key.indexOf('?')<0?'?':'&')+'gate=connection-test&dev=TEST0000&t='+Date.now()).then(function(l){
          var j=l.j||{};
          if(j.reason==='gate')add(true,'Key script to sheet script: OK. The key script can ask your sheet script about passes.');
          else if(j.reason==='down')add(false,'Key script to sheet script: the key script got no usable answer from your sheet script. '+(j.detail||'')+' Also check SHEET_SCRIPT_URL in the key script, and that you allowed it to connect to an external service.');
          else if(j.reason==='setup')add(false,'Key script: SHEET_SCRIPT_URL still says PASTE_THE_SHEET_SCRIPT_URL_HERE. Paste your sheet script address and deploy a new version.');
          else if(j.reason==='closed')add(false,'The game is closed: GAME_OPEN is false in the key script.');
          else add(false,'Key script answered something unexpected: '+JSON.stringify(j).slice(0,80));
          return out;
        });
      });
    });
  });
}

/* ---- error reporting: shown to the player and logged to the sheet (max 8 per visit, no repeats) ---- */
var reported={},reportCount=0;
function report(code,detail){
  var key=code+'|'+detail;
  if(reported[key]||reportCount>=8)return;
  reported[key]=1;reportCount++;
  try{
    load().then(function(){ /* wait until the settings are known, so early errors are not lost */
      if(!online())return; /* nowhere to send it (e.g. CFG-101) */
      call({action:'log',code:code,detail:String(detail||'').slice(0,300),name:getName(),
            page:String(location.pathname||'').slice(0,100),ua:String(navigator.userAgent||'').slice(0,200)});
    });
  }catch(e){}
}

/* Turns a failed reply into a player-friendly message that includes the error code, and reports it. */
function explain(j,prefix){
  j=j||{};
  if(j.reason==='old-script')return 'The sheet script is old and does not have the username login yet (error GATE-103). Nothing was sent, so this device is not locked. Tell the owner to deploy the new sheet script (backend/Code.gs), then tap Log in again.';
  if(j.reason==='gate')return 'Your login has run out (error GATE-401). Reload the game and log in with your username again.';
  if(j.reason==='net'){
    report(prefix+'-101',j.raw);
    if(prefix==='GATE')return 'Could not reach the sheet script (error GATE-101). Your internet may be fine: this also happens when the script is not deployed with "Who has access: Anyone", or its address in leaderboard-data.json is wrong. Tap Test connection to see which.';
    return 'Could not reach the server (error '+prefix+'-101). Check your connection.';
  }
  if(j.reason==='bad-reply'||j.reason==='bad request'){report(prefix+'-102',j.raw||j.reason);return 'The server sent an unexpected reply (error '+prefix+'-102).';}
  if(prefix==='SUB'&&(j.reason==='full'||j.reason==='server error')){report('SUB-103',j.reason);return 'The server could not save your score (error SUB-103).';}
  return j.reason||'Something went wrong.';
}

/* action: 'register' or 'login'. Resolves {ok:true,name} or {ok:false,reason}. */
var authP=null;
function auth(action,name,password){
  if(authP)return authP; /* a second tap on Create account / Log in waits for the first reply */
  authP=load().then(function(){
    if(!online())return {ok:false,reason:'Online leaderboard is not set up yet.'};
    name=String(name||'').replace(/\s+/g,' ').trim();
    if(!name)return {ok:false,reason:'Enter a username.'};
    if(!password)return {ok:false,reason:'Enter a password.'};
    return call({action:action==='register'?'register':'login',name:name,password:password}).then(function(j){
      if(j&&j.ok&&j.token){store(NAME_KEY,j.name);store(TOKEN_KEY,j.token);setSkipped(false);return {ok:true,name:j.name};}
      return {ok:false,reason:explain(j,'AUTH')};
    });
  }).then(function(r){authP=null;return r;},function(e){authP=null;throw e;});
  return authP;
}

function boardById(id){
  for(var i=0;i<cfg.boards.length;i++)if(cfg.boards[i].id===id)return cfg.boards[i];
  return cfg.boards[0];
}

/* One request for every tab. Resolves true if the cache was refreshed. */
function fetchAll(){
  if(allP)return allP;
  allP=load().then(function(){
    if(!online()||!gateOk())return false; /* the boards are only given to someone who passed the gate */
    var spec=cfg.boards.map(function(b){return b.id+','+b.sortBy+','+(b.mode||'');}).join(';');
    var url=cfg.backend.url+(cfg.backend.url.indexOf('?')<0?'?':'&')+'all=1&spec='+encodeURIComponent(spec)+
            '&limit='+cfg.limit+'&gate='+encodeURIComponent(gateToken())+'&dev='+encodeURIComponent(devId())+'&t='+Date.now();
    return fetch(url)
      .then(function(r){if(!r.ok)throw {code:'LB-101',detail:'http '+r.status};return r.text();},
            function(err){throw {code:'LB-101',detail:String(err&&err.message||err)};})
      .then(function(t){
        var j;try{j=JSON.parse(t);}catch(e){throw {code:'LB-102',detail:'not json: '+String(t).slice(0,80)};}
        if(j&&j.reason==='gate'){gateLose();throw {code:'',detail:''};}
        if(!j||!j.ok||!j.boards||typeof j.boards!=='object')throw {code:'LB-102',detail:'unexpected shape (old Code.gs?)'};
        var now=Date.now();
        Object.keys(j.boards).forEach(function(id){
          if(Array.isArray(j.boards[id]))cache[id]={res:{rows:j.boards[id],source:'online'},t:now,backup:null};
        });
        lastErr='';return true;
      })
      .catch(function(e){
        if(e&&e.code==='')return false; /* the pass expired: the game asks for the username again, nothing to report */
        lastErr=(e&&e.code)||'LB-101';
        report(lastErr,(e&&e.detail)||String(e));
        return false;
      });
  }).then(function(v){allP=null;return v;});
  return allP;
}

function offline(id,err){
  var b=boardById(id);
  var rows=(cfg.entries||[]).filter(function(e){return !b.mode||e.mode===b.mode;})
    .sort(function(a,c){return (c[b.sortBy]||0)-(a[b.sortBy]||0);}).slice(0,cfg.limit);
  return {rows:rows,source:'offline',error:err||''};
}

/* Instant read of whatever is cached: {res,fresh} or null. Never touches the network. */
function cached(id){
  var c=cache[id];
  return c?{res:c.res,fresh:Date.now()-c.t<FRESH_MS}:null;
}

/* Resolves {rows,source:'online'|'offline',error?}. Uses the cache when fresh; force=true always asks the server. */
function fetchBoard(id,force){
  return load().then(function(){
    if(!online())return offline(id,cfgErr);
    var c=cache[id];
    if(c&&!force&&Date.now()-c.t<FRESH_MS)return c.res;
    return fetchAll().then(function(){
      var c2=cache[id];
      if(c2)return c2.res;
      return offline(id,lastErr||'LB-101');
    });
  });
}

/* Mark every cached board stale (after posting a score) but keep showing it until the refresh arrives. */
function invalidate(){Object.keys(cache).forEach(function(k){cache[k].t=0;});}

/* ---- fast posting ----
   beginRun()  at the start of every run
   stage(run)  when the player is down to their last tender: logs in once on the server and gets a one-use ticket.
               Nothing is written to the sheet yet.
   submit(run) after the loss: sends the final score with the ticket (no Users lookup), falls back to the slow path.
   A random runId makes retries safe, so the same run can never be saved twice. */
var run={id:'',ticket:'',staged:false,p:null};
function newId(){
  var a='abcdefghijklmnopqrstuvwxyz0123456789',o='';
  for(var i=0;i<20;i++)o+=a.charAt(Math.floor(Math.random()*a.length));
  return o;
}
var lastWarm=0;
/* Apps Script goes to sleep when idle and the first request after that is slow. A tiny GET at the start of a run wakes it up. */
function warm(){
  var now=Date.now();
  if(now-lastWarm<60000)return;
  lastWarm=now;
  load().then(function(){
    if(!online()||!loggedIn())return;
    fetch(cfg.backend.url+(cfg.backend.url.indexOf('?')<0?'?':'&')+'ping=1&t='+now).catch(function(){});
  });
}
function beginRun(){run={id:newId(),ticket:'',staged:false,p:null};warm();}
beginRun();

function stage(r){
  if(run.staged)return;
  run.staged=true;
  run.p=load().then(function(){
    if(!online()||!loggedIn())return;
    return call({action:'stage',name:getName(),token:read(TOKEN_KEY),mode:r&&r.mode==='infinite'?'infinite':'normal'})
      .then(function(j){if(j&&j.ok&&j.ticket)run.ticket=j.ticket;}); /* any failure just means the normal slow path is used */
  }).catch(function(){});
}

/* ---- retry queue: a score that could not be sent is kept on this device and sent later ---- */
var QKEY='sauceboss-lbqueue';
function qRead(){try{return JSON.parse(read(QKEY)||'[]');}catch(e){return [];}}
function qWrite(a){store(QKEY,a.length?JSON.stringify(a.slice(-5)):null);}
function enqueue(entry){
  var a=qRead().filter(function(x){return x.data.runId!==entry.data.runId;});
  a.push(entry);qWrite(a);
}
var flushing=false;
function flush(){
  if(flushing||!online()||!loggedIn())return Promise.resolve();
  flushing=true;
  var me=getName();
  function next(){
    var a=qRead(),i;
    for(i=0;i<a.length;i++)if(a[i].name===me)break;
    if(i>=a.length){flushing=false;return Promise.resolve();}
    var e=a[i];
    return call(Object.assign({action:'submit',name:me,token:read(TOKEN_KEY)},e.data)).then(function(j){
      if(j&&(j.reason==='net'||j.reason==='bad-reply'||j.reason==='auth'||j.reason==='gate')){flushing=false;return;} /* try again later */
      var b=qRead().filter(function(x){return x.data.runId!==e.data.runId;});qWrite(b);
      if(j&&j.ok)invalidate();
      return next();
    });
  }
  return next().catch(function(){flushing=false;});
}
window.addEventListener('online',function(){flush();flushMoney();});

/* ---- money ledger: every cash gain/spend is sent to the player's "Money" tab in the sheet ----
   money(change, source, detail, balanceAfter) is called by the game. Entries are kept on the device and sent in
   small batches (every 20s, after a game, and when the tab is hidden), so nothing is lost if the connection drops.
   Only signed-in players are logged, because the sheet needs to know whose money it is. */
var MKEY='sauceboss-lbmoney',moneySending=false,moneyTimer=null,sendingLen=0;
function mRead(){try{return JSON.parse(read(MKEY)||'[]');}catch(e){return [];}}
function mWrite(a){store(MKEY,a.length?JSON.stringify(a.slice(-200)):null);}
function pushMoney(d,src,detail,bal,merge){
  if(!loggedIn()||!isFinite(d)||!isFinite(bal))return;
  var a=mRead(),now=Date.now(),last=a[a.length-1];
  /* run earnings tick many times a second: fold them into one row per ~30 seconds */
  var busy=moneySending&&a.length<=sendingLen; /* never change a row that is already on its way */
  if(merge&&last&&!busy&&last.s===src&&last.x===detail&&last.m&&now-last.m<30000){last.d+=d;last.b=bal;}
  else a.push({t:new Date(now).toISOString(),d:Math.round(d),b:Math.round(bal),s:String(src||'').slice(0,30),x:String(detail||'').slice(0,80),m:merge?now:0});
  mWrite(a);
  if(!moneyTimer)moneyTimer=setTimeout(function(){moneyTimer=null;flushMoney();},20000);
}
function money(d,src,detail,bal){if(d)pushMoney(d,src,detail,bal,src==='Run earnings');}
function moneySnapshot(bal){pushMoney(0,'Session start','',bal,false);}
function flushMoney(){
  if(moneySending)return Promise.resolve();
  var a=mRead();
  if(!a.length)return Promise.resolve();
  return load().then(function(){
    if(!online()||!loggedIn())return;
    moneySending=true;
    var batch=a.slice(0,50);sendingLen=batch.length;
    return call({action:'ledger',name:getName(),token:read(TOKEN_KEY),
      rows:batch.map(function(r){return {t:r.t,d:r.d,b:r.b,s:r.s,x:r.x};})})
      .then(function(j){
        moneySending=false;
        if(j&&j.ok){ /* drop what was sent, keep anything added meanwhile */
          var cur=mRead();mWrite(cur.slice(batch.length));
          if(cur.length>batch.length)setTimeout(flushMoney,500);
        }
      });
  }).catch(function(){moneySending=false;});
}
if(typeof document!=='undefined'&&document.addEventListener){
  document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')flushMoney();});
}

/* ---- admin gifts: skins, money and gems typed into the sheet's Admin tab ----
   The game registers a handler with onGrant(fn). checkGrants() asks the server for this player's pending rows,
   hands each one to the handler, remembers the ids it applied (so a lost reply can never apply one twice),
   and tells the server whether each one worked. */
var GKEY='sauceboss-lbgrants',checking=false,grantHandler=null,authLostHandler=null,lastCheck=0,grantTimer=null;
function gRead(){try{return JSON.parse(read(GKEY)||'[]');}catch(e){return [];}}
function gWrite(a){store(GKEY,a.length?JSON.stringify(a.slice(-100)):null);}
function onGrant(fn){grantHandler=fn;}
function onAuthLost(fn){authLostHandler=fn;}
function checkGrants(){
  if(checking||!grantHandler)return Promise.resolve();
  lastCheck=Date.now();
  return load().then(function(){
    if(!online()||!loggedIn())return;
    checking=true;
    return call({action:'grants',name:getName(),token:read(TOKEN_KEY)}).then(function(j){
      if(j&&j.reason==='auth'){ /* the server no longer accepts this login (for example it was reset): sign out and ask again */
        checking=false;logout();try{if(authLostHandler)authLostHandler();}catch(e){}return;
      }
      if(!j||!j.ok||!j.grants||!j.grants.length){checking=false;return;}
      var done=gRead(),results=[];
      j.grants.forEach(function(g){
        if(done.indexOf(g.id)>=0){results.push({id:g.id,ok:true,msg:'already applied'});return;}
        var r;
        try{r=grantHandler(g)||{ok:false,msg:'no result'};}catch(e){r={ok:false,msg:'game error'};}
        if(r.ok)done.push(g.id);
        results.push({id:g.id,ok:!!r.ok,msg:String(r.msg||'').slice(0,80)});
      });
      gWrite(done);
      return call({action:'ack',name:getName(),token:read(TOKEN_KEY),results:results}).then(function(){checking=false;});
    });
  }).catch(function(){checking=false;});
}
function startGrantPolling(){
  if(grantTimer)return;
  grantTimer=setInterval(function(){
    if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
    checkGrants();
  },120000);
  if(typeof document!=='undefined'&&document.addEventListener){
    document.addEventListener('visibilitychange',function(){
      if(document.visibilityState==='visible'&&Date.now()-lastCheck>30000)checkGrants();
    });
  }
}

/* ---- optimistic board: show the player's own score on the board straight away ----
   Each player has one row per board (their best), so a new score only appears if it beats their old one. */
function optimistic(r){
  var name=getName();if(!name)return;
  var mode=r.mode==='infinite'?'infinite':'normal';
  var row={name:name,mode:mode,score:r.score|0,dips:r.dips|0,cash:r.cash|0,level:r.level|0,opt:true};
  var low=name.toLowerCase();
  cfg.boards.forEach(function(b){
    var c=cache[b.id];
    if(!c||(b.mode&&b.mode!==mode)||!(row[b.sortBy]>0))return;
    var old=null;
    c.res.rows.forEach(function(x){if(String(x.name).toLowerCase()===low)old=x;});
    if(old&&(old[b.sortBy]||0)>=row[b.sortBy])return; /* not a new best: nothing changes */
    if(!c.backup)c.backup=c.res;
    var rows=c.res.rows.filter(function(x){return String(x.name).toLowerCase()!==low;});
    rows.push(row);
    rows.sort(function(a,z){return (z[b.sortBy]||0)-(a[b.sortBy]||0);});
    c.res={rows:rows.slice(0,cfg.limit),source:c.res.source};
  });
}
function rollback(){
  cfg.boards.forEach(function(b){
    var c=cache[b.id];
    if(c&&c.backup){c.res=c.backup;c.backup=null;}
  });
}

function wait(ms){return new Promise(function(res){setTimeout(res,ms);});}

/* r = {mode,score,dips,cash,level}. Needs a signed-in account.
   Resolves {ok:true} or {ok:false,reason,needLogin?}. */
function submit(r){
  return load().then(function(){
    if(!online())return {ok:false,reason:'Online leaderboard is not set up yet.'};
    if(!loggedIn())return {ok:false,reason:'Sign in to post your score.',needLogin:true};
    if(!run.id)run.id=newId();
    var data={
      runId:run.id,
      mode:r.mode==='infinite'?'infinite':'normal',
      score:Math.max(0,Math.floor(r.score||0)),
      dips:Math.max(0,Math.floor(r.dips||0)),
      cash:Math.max(0,Math.floor(r.cash||0)),
      level:Math.max(1,Math.floor(r.level||1))
    };
    function finish(j){
      if(j&&j.ok){run.ticket='';invalidate();return {ok:true};}
      if(j&&j.reason==='auth'){logout();return {ok:false,reason:'Please sign in again.',needLogin:true};}
      if(j&&j.reason==='gate'){
        enqueue({name:getName(),data:data}); /* kept on this device and sent once the player logs in again */
        return {ok:true,queued:true,code:'GATE-401',reason:explain(j,'SUB')};
      }
      if(j&&(j.reason==='net'||j.reason==='bad-reply')){
        var msg=explain(j,'SUB'); /* reports the error code */
        enqueue({name:getName(),data:data});
        return {ok:true,queued:true,code:j.reason==='net'?'SUB-101':'SUB-102',reason:msg};
      }
      return {ok:false,reason:explain(j,'SUB')};
    }
    function slow(){
      return call(Object.assign({action:'submit',name:getName(),token:read(TOKEN_KEY)},data)).then(finish);
    }
    /* if staging is still in flight, give it a moment, then use whatever we have */
    return Promise.race([run.p||Promise.resolve(),wait(2500)]).then(function(){
      if(!run.ticket)return slow();
      return call(Object.assign({action:'commit',ticket:run.ticket,name:getName()},data)).then(function(j){
        if(j&&j.reason==='ticket'){run.ticket='';return slow();} /* expired or already used: same runId, so no duplicate */
        return finish(j);
      });
    });
  });
}

/* Renders rows into a container using textContent only (names are untrusted). */
function render(container,result,boardId){
  var b=boardById(boardId);
  container.textContent='';
  if(!result.rows.length){
    var p=document.createElement('p');p.className='lede';p.textContent='No scores yet. Be the first!';container.appendChild(p);return;
  }
  var me=getName().toLowerCase();
  result.rows.forEach(function(r,i){
    var li=document.createElement('div');li.className='lb-row'+(me&&String(r.name).toLowerCase()===me?' me':'');
    var rank=document.createElement('span');rank.className='lb-rank';rank.textContent=String(i+1);
    var nm=document.createElement('span');nm.className='lb-name';nm.textContent=String(r.name);
    var v=document.createElement('b');v.className='lb-val';
    var val=r[b.sortBy]||0;v.textContent=(b.unit==='$'?'$'+val:val);
    li.appendChild(rank);li.appendChild(nm);li.appendChild(v);container.appendChild(li);
  });
}

window.SauceLB={load:load,isOnline:online,fetchBoard:fetchBoard,cached:cached,prefetch:fetchAll,invalidate:invalidate,
  submit:submit,stage:stage,beginRun:beginRun,optimistic:optimistic,rollback:rollback,flush:flush,money:money,moneySnapshot:moneySnapshot,flushMoney:flushMoney,onGrant:onGrant,onAuthLost:onAuthLost,gateOk:gateOk,gateExp:gateExp,diagnose:diagnose,deviceShort:deviceShort,gateToken:gateToken,deviceId:devId,clearGate:function(){store(GATE_KEY,null);store(GATE_EXP_KEY,null);},config:function(){return cfg;},configError:function(){return cfgErr;},gateTry:gateTry,gateLockedUntil:gateLockedUntil,onGateNeeded:onGateNeeded,afterGate:afterGate,checkGrants:checkGrants,render:render,report:report,auth:auth,logout:logout,loggedIn:loggedIn,getName:getName,
  skipped:skipped,setSkipped:setSkipped,boards:function(){return cfg.boards;}};
load();
})();
