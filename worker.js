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

async function storeDaily(env, parsed, checkedAt, hash) {
  const existing=await env.DB.prepare("SELECT status, schedule_json, source_hash, source_updated_at, checked_at FROM daily_schedules WHERE schedule_date=?").bind(parsed.date).first();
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
  const final=await env.DB.prepare("SELECT status, checked_at, source_updated_at, source_hash, schedule_json, reason FROM daily_schedules WHERE schedule_date=?").bind(parsed.date).first();
  return { date:parsed.date, status:final.status, checkedAt:final.checked_at,
    sourceUpdatedAt:final.source_updated_at, changed:!!(final.source_hash && final.source_hash!==hash),
    reason:final.reason || null };
}
async function checkDate(env,date) {
  const checkedAt=new Date().toISOString();
  try {
    const response=await fetchDaily(date);
    const parsed=parseScheduleHtml(response.html,date);
    const hash=await sha256Hex(response.html);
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
function cors(headers={}) {
  return {"access-control-allow-origin":"*","access-control-allow-methods":"GET,OPTIONS,POST",
    "access-control-allow-headers":"content-type","cache-control":"no-store",...headers};
}
function json(data,status=200) {
  return new Response(JSON.stringify(data,null,2),{status,headers:cors({"content-type":"application/json; charset=utf-8"})});
}
export default {
  async scheduled(_event,env,ctx) { /* Schedule is fetched by GitHub Actions; keep Worker cron inert. */ },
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
      const hash=await sha256Hex(html);
      const saved=await storeDaily(env,parsed,checkedAt,hash);
      return json({ok:parsed.status==="published",...saved,foundQueues:parsed.queues?12:(parsed.foundQueues||0)});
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
