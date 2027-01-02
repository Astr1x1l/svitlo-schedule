const OFFICIAL_PAGE = "https://www.poe.pl.ua/disconnection/power-outages/";
const OFFICIAL_ENDPOINT = "https://www.poe.pl.ua/customs/newgpv-info.php";
const TZ = "Europe/Kyiv";
const QUEUES = ["1.1","1.2","2.1","2.2","3.1","3.2","4.1","4.2","5.1","5.2","6.1","6.2"];
const FETCH_TIMEOUT_MS = 60000;

function dateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, dmy: `${p.day}-${p.month}-${p.year}` };
}
function addDaysISO(iso, count) {
  const [y,m,d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y,m-1,d+count));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,"0")}-${String(dt.getUTCDate()).padStart(2,"0")}`;
}
function decodeEntities(s) {
  return s.replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&")
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCharCode(parseInt(n,16)));
}
function plain(s) { return decodeEntities(s.replace(/<[^>]*>/g," ")).replace(/\s+/g," ").trim(); }
function parseClock(s) {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h=Number(m[1]), min=Number(m[2]);
  if (h===24 && min===0) return 1440;
  if (h>23 || min>59) return null;
  return h*60+min;
}
function parseScheduleHtml(html, date) {
  const header=plain(html.match(/<div[^>]*class=["'][^"']*gpvinfodetail[^"']*["'][^>]*>([\s\S]*?)<p[^>]*class=["'][^"']*gpv-title/i)?.[1] || "");
  const dateMatch=header.match(/(\d{1,2})\s+(січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)\s+(20\d{2})/i);
  const monthMap={"січня":"01","лютого":"02","березня":"03","квітня":"04","травня":"05","червня":"06","липня":"07","серпня":"08","вересня":"09","жовтня":"10","листопада":"11","грудня":"12"};
  const headerDate=dateMatch?`${dateMatch[3]}-${monthMap[dateMatch[2].toLowerCase()]}-${String(Number(dateMatch[1])).padStart(2,"0")}`:null;
  if(headerDate!==date) return {status:"not_published",date,queues:null,reason:headerDate?"response_date_mismatch":"response_date_missing",responseDate:headerDate};
  const list = html.match(/<ul[^>]*class=["'][^"']*gpv-periods[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (!list) return { status:"not_published", date, queues:null, reason:"queue_period_list_missing" };
  const queues = {};
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let li;
  while ((li=liRe.exec(list[1]))) {
    const body=li[1];
    const q=body.match(/<b>\s*(\d\.\d)\s*<\/b>/i)?.[1];
    if (!q || !QUEUES.includes(q)) continue;
    const times=[...body.matchAll(/(\d{2}:\d{2})\s*[–—-]\s*(\d{2}:\d{2})/g)]
      .map(m=>({start:m[1],end:m[2],startMin:parseClock(m[1]),endMin:parseClock(m[2])}));
    if (!times.length || times.some(t=>t.startMin===null || t.endMin===null || t.endMin<=t.startMin)) continue;
    queues[q]=times.map(({start,end})=>({start,end}));
  }
  const found=Object.keys(queues).length;
  if (found !== 12 || QUEUES.some(q=>!queues[q])) {
    return { status:"not_published", date, queues:null, reason:"incomplete_queue_matrix", foundQueues:found };
  }
  const updated=html.match(/Оновлено:\s*([^<]+)/i)?.[1]?.trim() || null;
  return { status:"published", date, queues, sourceUpdatedAt:updated };
}
async function sha256Hex(input) {
  const buf=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function fetchDaily(date) {
  const dmy=date.split("-").reverse().join("-");
  const body=new URLSearchParams({seldate:JSON.stringify({date_in:dmy})});
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),FETCH_TIMEOUT_MS);
  try {
    const res=await fetch(OFFICIAL_ENDPOINT,{
      method:"POST",body,signal:controller.signal,
      headers:{
        "content-type":"application/x-www-form-urlencoded; charset=UTF-8",
        "accept":"application/json, text/javascript, */*; q=0.01",
        "origin":"https://www.poe.pl.ua",
        "referer":OFFICIAL_PAGE,
        "x-requested-with":"XMLHttpRequest"
      }
    });
    const html=await res.text();
    if(!res.ok) throw new Error(`POE HTTP ${res.status}`);
    return {html,status:res.status};
  } finally { clearTimeout(timer); }
}
async function probeOne(url, options = {}, timeoutMs = 10000) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const body = await response.text();
    return {
      ok: response.ok,
      httpStatus: response.status,
      elapsedMs: Date.now() - started,
      contentType: response.headers.get("content-type"),
      server: response.headers.get("server"),
      cfRay: response.headers.get("cf-ray"),
      responseLength: body.length,
      sample: body.slice(0, 300)
    };
  } catch (error) {
    return {
      ok: false,
      elapsedMs: Date.now() - started,
      error: String(error),
      errorName: error && error.name ? error.name : null
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeConnectivity() {
  return await probeOne("https://example.com/", {
    method: "GET",
    headers: { "accept": "text/html,*/*;q=0.8" }
  }, 8000);
}

async function probePoe(date) {
  const dmy = date.split("-").reverse().join("-");
  const body = new URLSearchParams({ seldate: JSON.stringify({ date_in: dmy }) });
  const page = await probeOne(OFFICIAL_PAGE, {
    method: "GET",
    headers: { "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" }
  });
  const endpoint = await probeOne(OFFICIAL_ENDPOINT, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "accept": "application/json, text/javascript, */*; q=0.01",
      "origin": "https://www.poe.pl.ua",
      "referer": OFFICIAL_PAGE,
      "x-requested-with": "XMLHttpRequest"
    }
  });
  return { page, endpoint };
}


const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"===".slice((s.length+3)%4)),c=>c.charCodeAt(0));
const enc = new TextEncoder();
async function pushInit(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, queue TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_events (event_key TEXT PRIMARY KEY, created_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_config (config_key TEXT PRIMARY KEY, config_value TEXT NOT NULL)").run();
}
async function vapidPublic(env) {
  await pushInit(env);
  const row=await env.DB.prepare("SELECT config_value FROM push_config WHERE config_key='vapid_public'").first();
  return row?.config_value || null;
}
async function hkdfExtract(salt,ikm) {
  const key=await crypto.subtle.importKey("raw",salt,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC",key,ikm));
}
async function hkdfExpand(prk,info,length) {
  const key=await crypto.subtle.importKey("raw",prk,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  let previous=new Uint8Array(0),out=new Uint8Array(0),counter=1;
  while(out.length<length) {
    const input=new Uint8Array([...previous,...info,counter++]);
    previous=new Uint8Array(await crypto.subtle.sign("HMAC",key,input));
    out=new Uint8Array([...out,...previous]);
  }
  return out.slice(0,length);
}
async function sendWebPush(env,sub,payload,ttlSeconds=60) {
  const privateKey=env.VAPID_PRIVATE_KEY;
  const publicKey=await vapidPublic(env);
  if(!privateKey||!publicKey) throw new Error("VAPID_NOT_CONFIGURED");
  const endpoint=new URL(sub.endpoint);
  const now=Math.floor(Date.now()/1000);
  const jwtHead=b64u(enc.encode(JSON.stringify({typ:"JWT",alg:"ES256"})));
  const jwtBody=b64u(enc.encode(JSON.stringify({aud:endpoint.origin,exp:now+43200,sub:"mailto:svitlo.notifications@example.com"})));
  const signingInput=jwtHead+"."+jwtBody;
  const pkcs8=unb64u(privateKey);
  const signingKey=await crypto.subtle.importKey("pkcs8",pkcs8,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},signingKey,enc.encode(signingInput));
  const authJwt=signingInput+"."+b64u(sig);
  const ua=unb64u(sub.p256dh), auth=unb64u(sub.auth);
  const serverPair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const serverPub=new Uint8Array(await crypto.subtle.exportKey("raw",serverPair.publicKey));
  const uaKey=await crypto.subtle.importKey("raw",ua,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:uaKey},serverPair.privateKey,256));
  const authPrk=await hkdfExtract(auth,shared);
  const keyInfo=new Uint8Array([...enc.encode("WebPush: info\0"),...ua,...serverPub]);
  const ikm=await hkdfExpand(authPrk,keyInfo,32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const prk=await hkdfExtract(salt,ikm);
  const cek=await hkdfExpand(prk,enc.encode("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdfExpand(prk,enc.encode("Content-Encoding: nonce\0"),12);
  const aes=await crypto.subtle.importKey("raw",cek,{name:"AES-GCM"},false,["encrypt"]);
  const plain=new Uint8Array([...enc.encode(JSON.stringify(payload)),2]);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},aes,plain));
  const header=new Uint8Array(16+4+1+serverPub.length);
  header.set(salt,0); new DataView(header.buffer).setUint32(16,4096); header[20]=serverPub.length; header.set(serverPub,21);
  const body=new Uint8Array([...header,...cipher]);
  const response=await fetch(sub.endpoint,{method:"POST",headers:{
    "Authorization":"vapid t="+authJwt+", k="+publicKey,
    "Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream","TTL":String(Math.max(0,Math.floor(ttlSeconds)))
  },body});
  if(response.status===404||response.status===410) {
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(sub.endpoint).run();
  } else if(!response.ok) throw new Error("PUSH_HTTP_"+response.status);
}
async function sendToQueue(env,queue,payload,setting) {
  const rows=await env.DB.prepare("SELECT endpoint,queue,p256dh,auth,settings_json FROM push_subscriptions WHERE queue=?").bind(queue).all();
  for(const row of rows.results||[]) {
    let settings={}; try{settings=JSON.parse(row.settings_json||"{}")}catch{}
    if(settings.enabled===false || settings[setting]===false) continue;
    try{await sendWebPush(env,row,payload,60)}catch(e){console.log("push failed",String(e))}
  }
}
async function processNotifications(env) {
  await pushInit(env);
  const now=new Date(), today=dateParts(now).iso, clockNow=new Intl.DateTimeFormat("en-GB",{timeZone:TZ,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(now).split(":"), minuteNow=Number(clockNow[0])*60+Number(clockNow[1]);
  // Timed reminders are only valid for the current Kyiv calendar date.
  // Tomorrow's schedule may be loaded in advance, but must never trigger notifications today.
  for(const date of [today]) {
    const row=await env.DB.prepare("SELECT status,schedule_json,source_hash FROM daily_schedules WHERE schedule_date=?").bind(date).first();
    if(!row||row.status!=="published"||!row.schedule_json) continue;
    const queues=JSON.parse(row.schedule_json);
    for(const [queue,periods] of Object.entries(queues)) {
      for(const p of periods) {
        const start=Number(p.start.slice(0,2))*60+Number(p.start.slice(3));
        const end=p.end==="24:00"?1440:Number(p.end.slice(0,2))*60+Number(p.end.slice(3));
        for(const event of [{at:start-30,type:"off",setting:"off30",label:"Вимкнення світла через 30 хвилин"},{at:end-30,type:"on",setting:"on30",label:"Увімкнення світла через 30 хвилин"}]) {
          if(event.at<0||event.at>=1440||event.at!==minuteNow) continue;
          const key=date+"|"+queue+"|"+event.type+"|"+event.at+"|"+row.source_hash;
          const seen=await env.DB.prepare("SELECT event_key FROM push_events WHERE event_key=?").bind(key).first();
          if(seen) continue;
          await env.DB.prepare("INSERT OR IGNORE INTO push_events(event_key,created_at) VALUES(?,?)").bind(key,new Date().toISOString()).run();
          await sendToQueue(env,queue,{title:"Світло",body:event.label+" · "+queue,tag:key,url:"/"},event.setting);
        }
      }
    }
  }
}
function minutesOf(periods) {
  return (periods || []).reduce((sum, p) => {
    const start = Number(p.start.slice(0,2))*60 + Number(p.start.slice(3));
    const end = p.end === "24:00" ? 1440 : Number(p.end.slice(0,2))*60 + Number(p.end.slice(3));
    return sum + Math.max(0, end-start);
  }, 0);
}
function periodMinutes(p) {
  return {
    start: Number(p.start.slice(0,2))*60 + Number(p.start.slice(3)),
    end: p.end === "24:00" ? 1440 : Number(p.end.slice(0,2))*60 + Number(p.end.slice(3))
  };
}
function clockLabel(value) {
  if (value === 1440) return "24:00";
  return String(Math.floor(value/60)).padStart(2,"0")+":"+String(value%60).padStart(2,"0");
}
function mergeRanges(periods) {
  const ranges=(periods||[]).map(periodMinutes).filter(p=>p.end>p.start).sort((a,b)=>a.start-b.start);
  const out=[];
  for(const range of ranges) { const last=out[out.length-1]; if(last&&range.start<=last.end) last.end=Math.max(last.end,range.end); else out.push({...range}); }
  return out;
}
function subtractRanges(source,covered) {
  const result=[];
  for(const range of source) {
    let cursor=range.start;
    for(const cut of covered) {
      if(cut.end<=cursor) continue;
      if(cut.start>=range.end) break;
      if(cut.start>cursor) result.push({start:cursor,end:Math.min(cut.start,range.end)});
      cursor=Math.max(cursor,cut.end);
      if(cursor>=range.end) break;
    }
    if(cursor<range.end) result.push({start:cursor,end:range.end});
  }
  return result;
}
function durationLabel(minutes) {
  const total=Math.abs(Number(minutes)||0),hours=Math.floor(total/60),mins=total%60;
  const form=(n,one,few,many)=>{const last=n%10,lastTwo=n%100;return lastTwo>=11&&lastTwo<=14?many:last===1?one:last>=2&&last<=4?few:many;};
  const hourText=form(hours,"годину","години","годин");
  const minText=form(mins,"хвилину","хвилини","хвилин");
  if(hours&&mins) return hours+" "+hourText+" "+mins+" "+minText;
  if(hours) return hours+" "+hourText;
  return mins+" "+minText;
}
function rangeText(ranges) { return ranges.map(p=>clockLabel(p.start)+"–"+clockLabel(p.end)).join(", "); }
function queueChangeText(oldPeriods,newPeriods) {
  const oldOff=mergeRanges(oldPeriods),newOff=mergeRanges(newPeriods);
  const oldDuration=minutesOf(oldPeriods),newDuration=minutesOf(newPeriods);
  const same=(a,b)=>a.start===b.start&&a.end===b.end;
  const removed=oldOff.filter(oldRange=>!newOff.some(newRange=>same(oldRange,newRange)));
  const added=newOff.filter(newRange=>!oldOff.some(oldRange=>same(oldRange,newRange)));
  if(newDuration<oldDuration) return "Тривалість відключень зменшено.";
  if(newDuration>oldDuration) return "Тривалість відключень збільшено.";
  if(removed.length&&added.length) return "Змінено час відключень.";
  return "Графік відключень змінено.";
}
function sourceUpdateClock(value) {
  if(typeof value!=="string") return null;
  const match=value.match(/(?:^|\s)(\d{1,2}):(\d{2})(?:\s|$)/);
  if(!match) return null;
  const hour=Number(match[1]),minute=Number(match[2]);
  if(hour>23||minute>59) return null;
  return String(hour).padStart(2,"0")+":"+String(minute).padStart(2,"0");
}
async function notifyScheduleChanged(env,date,hash,changedQueues,previousQueues,newQueues,sourceUpdatedAt) {
  await pushInit(env);
  const updateClock=sourceUpdateClock(sourceUpdatedAt);
  const title=updateClock?"⚡ Графік оновлено о "+updateClock+"!":"⚡ Графік відключень оновлено!";
  for (const queue of changedQueues || []) {
    const rows=await env.DB.prepare("SELECT endpoint,queue,p256dh,auth,settings_json FROM push_subscriptions WHERE queue=?").bind(queue).all();
    const body=queueChangeText(previousQueues?.[queue],newQueues?.[queue]);
    for(const sub of rows.results||[]) {
      let settings={};try{settings=JSON.parse(sub.settings_json||"{}")}catch{}
      if(settings.enabled===false||settings.changed===false)continue;
      const key="changed|"+date+"|"+hash+"|"+queue+"|"+sub.endpoint;
      const seen=await env.DB.prepare("SELECT event_key FROM push_events WHERE event_key=?").bind(key).first();
      if(seen)continue;
      await env.DB.prepare("INSERT OR IGNORE INTO push_events(event_key,created_at) VALUES(?,?)").bind(key,new Date().toISOString()).run();
      try{await sendWebPush(env,sub,{title,body:"Черга "+queue+". "+body+" Перегляньте актуальний графік.",tag:key,url:"/"},3600)}catch(e){console.log("push failed",String(e))}
    }
  }
}
async function storeDaily(env, parsed, checkedAt, hash) {
  const existing=await env.DB.prepare("SELECT status, schedule_json, source_hash, source_updated_at, checked_at FROM daily_schedules WHERE schedule_date=?").bind(parsed.date).first();
  // Compare against the previously stored, verified queue matrix before writing the new snapshot.
  const changed=!!(parsed.status==="published" && existing && existing.status==="published" && existing.source_hash && existing.source_hash!==hash);
  const previousQueues=existing?.schedule_json ? JSON.parse(existing.schedule_json) : {};
  const changedQueues=changed ? QUEUES.filter(q=>JSON.stringify(previousQueues[q]||[])!==JSON.stringify(parsed.queues[q]||[])) : [];
  if(parsed.status==="published") {
    await env.DB.prepare(`INSERT INTO daily_schedules
      (schedule_date,status,checked_at,source_updated_at,source_hash,schedule_json,reason)
      VALUES(?,?,?,?,?,?,NULL)
      ON CONFLICT(schedule_date) DO UPDATE SET status='published',checked_at=excluded.checked_at,
      source_updated_at=excluded.source_updated_at,source_hash=excluded.source_hash,
      schedule_json=excluded.schedule_json,reason=NULL`)
      .bind(parsed.date,"published",checkedAt,parsed.sourceUpdatedAt,hash,JSON.stringify(parsed.queues)).run();
  } else if(!existing || existing.status!=="published") {
    await env.DB.prepare(`INSERT INTO daily_schedules
      (schedule_date,status,checked_at,source_updated_at,source_hash,schedule_json,reason)
      VALUES(?,?,?,NULL,?,NULL,?)
      ON CONFLICT(schedule_date) DO UPDATE SET status='not_published',checked_at=excluded.checked_at,
      source_hash=excluded.source_hash,reason=excluded.reason`)
      .bind(parsed.date,"not_published",checkedAt,hash,parsed.reason || "not_published").run();
  } else {
    // A transient malformed response must not erase the last verified schedule.
    await env.DB.prepare("UPDATE daily_schedules SET checked_at=? WHERE schedule_date=?").bind(checkedAt,parsed.date).run();
  }
  let notificationWarning = null;
  if(changed) {
    try {
      await notifyScheduleChanged(env,parsed.date,hash,changedQueues,previousQueues,parsed.queues,parsed.sourceUpdatedAt);
    } catch(error) {
      // Schedule persistence must not fail because a best-effort push notification failed.
      notificationWarning = String(error).slice(0,500);
      console.log("schedule_change_notification_failed date="+parsed.date+" detail="+notificationWarning);
    }
  }
  const final=await env.DB.prepare("SELECT status, checked_at, source_updated_at, source_hash, schedule_json, reason FROM daily_schedules WHERE schedule_date=?").bind(parsed.date).first();
  return { date:parsed.date, status:final.status, checkedAt:final.checked_at,
    sourceUpdatedAt:final.source_updated_at, changed,
    changedQueues, reason:final.reason || null, notificationWarning };
}
async function checkDate(env,date) {
  const checkedAt=new Date().toISOString();
  try {
    const response=await fetchDaily(date);
    const parsed=parseScheduleHtml(response.html,date);
    const hash=await sha256Hex(parsed.status==="published"?JSON.stringify(parsed.queues):response.html);
    const saved=await storeDaily(env,parsed,checkedAt,hash);
    return {...saved,httpStatus:response.status,foundQueues:parsed.queues?12:(parsed.foundQueues||0)};
  } catch(e) {
    const old=await env.DB.prepare("SELECT status FROM daily_schedules WHERE schedule_date=?").bind(date).first();
    if(!old) await env.DB.prepare("INSERT INTO daily_schedules (schedule_date,status,checked_at,reason) VALUES(?,'unavailable',?,?)").bind(date,checkedAt,String(e)).run();
    else await env.DB.prepare("UPDATE daily_schedules SET checked_at=? WHERE schedule_date=?").bind(checkedAt,date).run();
    return {date,status:old?.status||"unavailable",checkedAt,error:String(e)};
  }
}
async function runCheck(env) {
  const today=dateParts().iso;
  const dates=[today,addDaysISO(today,1)];
  const results=[];
  for(const date of dates) results.push(await checkDate(env,date));
  const checkedAt=new Date().toISOString();
  await env.DB.prepare("INSERT INTO monitor_runs (checked_at,result_json) VALUES(?,?)")
    .bind(checkedAt,JSON.stringify(results)).run();
  return {checkedAt,results};
}

async function refreshLogInit(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS refresh_dispatch_log (
    slot TEXT PRIMARY KEY, attempted_at TEXT NOT NULL, status TEXT NOT NULL,
    http_status INTEGER, detail TEXT
  )`).run();
}
async function dispatchRefreshIfDue(env) {
  await refreshLogInit(env);
  const now=new Date();
  const slotDate=new Date(Math.floor(now.getTime()/300000)*300000);
  const slot=slotDate.toISOString().slice(0,16);
  const attemptedAt=now.toISOString();
  const claim=await env.DB.prepare(
    "INSERT OR IGNORE INTO refresh_dispatch_log(slot,attempted_at,status,detail) VALUES(?,?,'starting',NULL)"
  ).bind(slot,attemptedAt).run();
  if(!claim.meta?.changes) return {skipped:true,reason:"slot_already_attempted",slot};
  if(!env.GITHUB_TOKEN) {
    await env.DB.prepare("UPDATE refresh_dispatch_log SET status='token_missing',detail=? WHERE slot=?")
      .bind("Add GITHUB_TOKEN as a Worker secret to enable Worker-triggered refreshes.",slot).run();
    console.log("refresh_dispatch token_missing slot="+slot);
    return {ok:false,status:"token_missing",slot};
  }
  try {
    const response=await fetch("https://api.github.com/repos/Astr1x1l/svitlo-schedule/actions/workflows/refresh.yml/dispatches",{
      method:"POST",
      headers:{
        "authorization":"Bearer "+env.GITHUB_TOKEN,
        "accept":"application/vnd.github+json",
        "x-github-api-version":"2022-11-28",
        "content-type":"application/json",
        "user-agent":"svitlo-refresh-scheduler"
      },
      body:JSON.stringify({ref:"main"})
    });
    const detail=response.ok?"workflow_dispatch accepted":(await response.text()).slice(0,500);
    await env.DB.prepare("UPDATE refresh_dispatch_log SET status=?,http_status=?,detail=? WHERE slot=?")
      .bind(response.ok?"dispatched":"github_error",response.status,detail,slot).run();
    console.log("refresh_dispatch status="+(response.ok?"dispatched":"github_error")+" http="+response.status+" slot="+slot);
    return {ok:response.ok,status:response.ok?"dispatched":"github_error",httpStatus:response.status,slot};
  } catch(error) {
    const detail=String(error).slice(0,500);
    await env.DB.prepare("UPDATE refresh_dispatch_log SET status='request_failed',detail=? WHERE slot=?").bind(detail,slot).run();
    console.log("refresh_dispatch request_failed slot="+slot+" detail="+detail);
    return {ok:false,status:"request_failed",slot};
  }
}function cors(headers={}) {
  return {"access-control-allow-origin":"*","access-control-allow-methods":"GET,OPTIONS,POST",
    "access-control-allow-headers":"content-type","cache-control":"no-store",...headers};
}
function json(data,status=200) {
  return new Response(JSON.stringify(data,null,2),{status,headers:cors({"content-type":"application/json; charset=utf-8"})});
}
export default {
  async scheduled(_event,env,ctx) {
    ctx.waitUntil((async()=>{
      await Promise.allSettled([processNotifications(env),dispatchRefreshIfDue(env)]);
    })());
  },
  async fetch(request,env) {
    const url=new URL(request.url);
    if(request.method==="OPTIONS") return new Response(null,{headers:cors()});
    if(url.pathname==="/api/test-poe" && request.method==="GET") {
      const date=url.searchParams.get("date") || dateParts().iso;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return json({ok:false,error:"date must be YYYY-MM-DD"},400);
      }
      const [internet, result] = await Promise.all([probeConnectivity(), probePoe(date)]);
      return json({
        date,
        internetTestUrl: "https://example.com/",
        internet,
        pageUrl: OFFICIAL_PAGE,
        endpointUrl: OFFICIAL_ENDPOINT,
        ...result
      }, internet.ok || result.page.ok || result.endpoint.ok ? 200 : 502);
    }

    if(url.pathname==="/api/push/vapid-public" && request.method==="GET") {
      const key=await vapidPublic(env);
      return key?json({publicKey:key}):json({error:"push_not_configured"},503);
    }
    if(url.pathname==="/api/push/subscribe" && request.method==="POST") {
      await pushInit(env);
      const body=await request.json().catch(()=>null);
      const sub=body?.subscription, queue=body?.queue, settings=body?.settings||{};
      if(!sub?.endpoint||!sub?.keys?.p256dh||!sub?.keys?.auth||!QUEUES.includes(queue)) return json({error:"invalid_subscription"},400);
      await env.DB.prepare("INSERT INTO push_subscriptions(endpoint,queue,p256dh,auth,settings_json,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET queue=excluded.queue,p256dh=excluded.p256dh,auth=excluded.auth,settings_json=excluded.settings_json")
        .bind(sub.endpoint,queue,sub.keys.p256dh,sub.keys.auth,JSON.stringify(settings),new Date().toISOString()).run();
      return json({ok:true});
    }
    if(url.pathname==="/api/push/test" && request.method==="POST") {
      const auth=request.headers.get("authorization")||"";
      if(!env.IMPORT_TOKEN || auth!==`Bearer ${env.IMPORT_TOKEN}`) return json({ok:false,error:"unauthorized"},401);
      await pushInit(env);
      const rows=await env.DB.prepare("SELECT endpoint,queue,p256dh,auth,settings_json FROM push_subscriptions").all();
      let sent=0,failed=0,skipped=0;
      for(const sub of rows.results||[]) {
        let settings={};try{settings=JSON.parse(sub.settings_json||"{}")}catch{}
        if(settings.enabled===false){skipped++;continue;}
        try {
          await sendWebPush(env,sub,{title:"Світло — тестове сповіщення",body:"Чудово! Push-сповіщення працюють на цьому пристрої.",tag:"svitlo-push-test",url:"/"},60);
          sent++;
        } catch(e) { failed++; console.log("test push failed",String(e)); }
      }
      return json({ok:true,total:(rows.results||[]).length,sent,failed,skipped});
    }
    if(url.pathname==="/api/push/unsubscribe" && request.method==="POST") {
      await pushInit(env);
      const body=await request.json().catch(()=>null);
      if(body?.endpoint) await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(body.endpoint).run();
      return json({ok:true});
    }
    if(url.pathname==="/api/import" && request.method==="POST") {
      const auth=request.headers.get("authorization") || "";
      if(!env.IMPORT_TOKEN || auth !== `Bearer ${env.IMPORT_TOKEN}`) {
        return json({ok:false,error:"unauthorized"},401);
      }
      let payload;
      try { payload=await request.json(); }
      catch { return json({ok:false,error:"invalid_json"},400); }
      const date=payload?.date;
      const html=payload?.html;
      if(typeof date!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof html!=="string" || html.length<100) {
        return json({ok:false,error:"date and html are required"},400);
      }
      const checkedAt=new Date().toISOString();
      const parsed=parseScheduleHtml(html,date);
      const hash=await sha256Hex(parsed.status==="published"?JSON.stringify(parsed.queues):html);
      const saved=await storeDaily(env,parsed,checkedAt,hash);
      return json({ok:parsed.status==="published",...saved,foundQueues:parsed.queues?12:(parsed.foundQueues||0)});
    }
    if(url.pathname==="/api/refresh-status" && request.method==="GET") {
      await refreshLogInit(env);
      const logs=await env.DB.prepare("SELECT slot,attempted_at,status,http_status,detail FROM refresh_dispatch_log ORDER BY slot DESC LIMIT 30").all();
      const schedules=await env.DB.prepare("SELECT schedule_date,status,checked_at,source_updated_at,reason FROM daily_schedules ORDER BY schedule_date DESC LIMIT 2").all();
      return json({
        service:"svitlo-refresh-monitor",
        checkedAt:new Date().toISOString(),
        dispatchConfigured:!!env.GITHUB_TOKEN,
        dispatches:logs.results||[],
        schedules:schedules.results||[],
        expectedIntervalMinutes:5
      });
    }
    if(url.pathname==="/api/health") {
      const last=await env.DB.prepare("SELECT checked_at,result_json FROM monitor_runs ORDER BY id DESC LIMIT 1").first();
      return json({service:"svitlo-poe-schedule",status:"online",lastCheck:last?.checked_at||null,lastResult:last?JSON.parse(last.result_json):null});
    }
    if(url.pathname==="/api/schedule" && request.method==="GET") {
      const date=url.searchParams.get("date")||dateParts().iso;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({status:"error",message:"date must be YYYY-MM-DD"},400);
      const row=await env.DB.prepare("SELECT * FROM daily_schedules WHERE schedule_date=?").bind(date).first();
      if(!row) return json({status:"checking",date,message:"Расписание ещё проверяется сервером."},202);
      if(row.status!=="published" || !row.schedule_json) {
        return json({status:row.status,date,checkedAt:row.checked_at,reason:row.reason||null,
          message:row.status==="not_published"?"График на эту дату ещё не опубликован.":"Не удалось получить данные. Попробуйте позже."},200);
      }
      return json({status:"published",date,checkedAt:row.checked_at,sourceUpdatedAt:row.source_updated_at,
        queues:JSON.parse(row.schedule_json)});
    }
    if(url.pathname==="/api/check-now" && request.method==="POST") return json({ok:false,message:"Schedule updates are performed by GitHub Actions."},410);
    if(url.pathname==="/api/monitor") {
      const rows=await env.DB.prepare("SELECT schedule_date,status,checked_at,source_updated_at,reason FROM daily_schedules ORDER BY schedule_date DESC LIMIT 10").all();
      return json({schedules:rows.results||[]});
    }
    return json({error:"not_found"},404);
  }
};