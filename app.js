const API_BASE="https://svitlo-api.dyachenko-yaros.workers.dev";
const TZ="Europe/Kyiv";
const QUEUES=["1.1","1.2","2.1","2.2","3.1","3.2","4.1","4.2","5.1","5.2","6.1","6.2"];
const $=id=>document.getElementById(id);
let queue=localStorage.getItem("svitlo.queue")||"4.1",todayData=null,tomorrowData=null,loading=true,lastError="",deferredInstall=null;
function parts(date=new Date()){return Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(date).map(x=>[x.type,x.value]));}
function isoDate(){const p=parts();return p.year+"-"+p.month+"-"+p.day;}
function addDays(iso,n){const a=iso.split("-").map(Number),d=new Date(Date.UTC(a[0],a[1]-1,a[2]+n));return d.getUTCFullYear()+"-"+String(d.getUTCMonth()+1).padStart(2,"0")+"-"+String(d.getUTCDate()).padStart(2,"0");}
function dateLabel(iso){const a=iso.split("-").map(Number);return new Date(Date.UTC(a[0],a[1]-1,a[2],12)).toLocaleDateString("uk-UA",{timeZone:TZ,day:"numeric",month:"long"});}
function minute(){const p=parts();return Number(p.hour)*60+Number(p.minute);}
function seconds(){const p=parts();return minute()*60+Number(p.second);}
function clock(s){const a=s.split(":").map(Number);return a[0]*60+a[1];}
function fmt(n){n=Math.max(0,Math.min(1440,n));return String(Math.floor(n/60)%24).padStart(2,"0")+":"+String(n%60).padStart(2,"0");}
function setText(id,v){const e=$(id);if(e)e.textContent=v;}
async function loadDate(date){const c=new AbortController(),t=setTimeout(()=>c.abort(),18000);try{const r=await fetch(API_BASE+"/api/schedule?date="+encodeURIComponent(date),{cache:"no-store",signal:c.signal,headers:{accept:"application/json"}});const d=await r.json();if(!r.ok&&r.status!==202)throw new Error(d.message||"HTTP "+r.status);return d;}finally{clearTimeout(t);}}
async function refresh(){const d=isoDate();loading=true;render();try{const v=await Promise.all([loadDate(d),loadDate(addDays(d,1))]);todayData=v[0];tomorrowData=v[1];lastError="";}catch(e){lastError=e.name==="AbortError"?"Час очікування сервера вичерпано":(e.message||"Немає зв’язку із сервером");}loading=false;render();}
function intervals(data){if(!data||data.status!=="published"||!data.queues||!Array.isArray(data.queues[queue]))return null;const off=data.queues[queue].map(x=>({start:clock(x.start),end:clock(x.end)})).filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.end>x.start).sort((a,b)=>a.start-b.start);let cursor=0,out=[];for(const x of off){if(x.start>cursor)out.push({start:cursor,end:x.start,off:false});out.push({start:x.start,end:x.end,off:true});cursor=Math.max(cursor,x.end);}if(cursor<1440)out.push({start:cursor,end:1440,off:false});return out;}
function countdown(target){if(target==null)return "—";const s=Math.max(0,target*60-seconds());return String(Math.floor(s/3600)).padStart(2,"0")+":"+String(Math.floor(s%3600/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");}
function message(data,date){if(data&&data.status==="not_published")return "Графік на "+dateLabel(date)+" ще не опубліковано";if(!data||data.status==="checking")return "Графік на "+dateLabel(date)+" ще перевіряється";if(data.status==="unavailable"||data.status==="error")return "Не вдалося перевірити графік на "+dateLabel(date)+". Спробуйте пізніше.";if(data.status==="published")return "Графік на "+dateLabel(date)+" опубліковано";return "Графік на "+dateLabel(date)+" ще перевіряється";}
function unavailable(msg){renderTimeline(null,minute());$("statusCard").classList.remove("off");setText("statusTitle",loading?"Завантажуємо графік":"Немає актуального графіка");setText("statusCaption",loading?"ЗВ’ЯЗОК ІЗ СЕРВЕРОМ":"ДАНІ НЕ ПІДТВЕРДЖЕНО");setText("countLabel","Наступна подія");setText("countdown","—");setText("statusFoot",msg||lastError||"Час увімкнення та вимкнення невідомий.");$("homeIntervals").innerHTML='<div class="no-periods">'+(msg||lastError||"Розклад завантажується.")+'</div>';$("periods").innerHTML=$("homeIntervals").innerHTML;}
function row(x,m){const active=m>=x.start&&m<x.end,off=x.off;return '<div class="interval-row '+(off?"interval-off":"interval-on")+(active?" interval-current":"")+'"><div class="interval-symbol">'+(off?"−":"ϟ")+'</div><div class="interval-copy"><b>'+fmt(x.start)+' – '+fmt(x.end)+'</b><small>'+(active?(off?"Зараз · немає світла":"Зараз · є світло"):(off?"Планове вимкнення":"За графіком є світло"))+'</small></div><span class="interval-state">'+(active?"Зараз":(off?"Немає світла":"Є світло"))+'</span></div>';}
function renderTimeline(ps,m){const track=$("timelineTrack"),marker=$("timelineNow");if(!track||!marker)return;marker.style.left=(track.offsetLeft+(m/1440)*track.clientWidth)+"px";marker.textContent="Зараз "+fmt(m);const current=ps?.find(x=>m>=x.start&&m<x.end);marker.classList.toggle("is-off",!!current?.off);marker.classList.toggle("is-on",!!current&&!current.off);if(!ps){track.replaceChildren();return;}const segments=ps.map(x=>{const el=document.createElement("div");el.className="timeline-segment "+(x.off?"is-off":"is-on");el.style.left=(x.start/1440*100)+"%";el.style.width=((x.end-x.start)/1440*100)+"%";return el;});track.replaceChildren(...segments);}
function render(){
  const today=isoDate(),tomorrow=addDays(today,1),m=minute();
  setText("dateLabel",new Date().toLocaleDateString("uk-UA",{timeZone:TZ,day:"2-digit",month:"short"}));
  setText("queueChip",queue+"　⌄");setText("queueSetting",queue+"　⌄");setText("scheduleQueue",queue);
  setText("sourceLabel",todayData&&todayData.status==="published"?"Дані Полтаваобленерго":"Офіційне джерело");
  const ps=intervals(todayData),tps=intervals(tomorrowData);
  if(!ps) unavailable(loading?"Отримуємо оприлюднений графік…":(lastError||message(todayData,today)));
  else {
    renderTimeline(ps,m);
    let timeline=ps.map(x=>({...x})).concat(tps?tps.map(x=>({...x,start:x.start+1440,end:x.end+1440})):[]);
    timeline.sort((a,b)=>a.start-b.start);
    const merged=[];
    for(const x of timeline) { const last=merged[merged.length-1]; if(last&&last.end===x.start&&last.off===x.off) last.end=x.end; else merged.push({...x}); }
    const active=merged.find(x=>m>=x.start&&m<x.end)||ps.find(x=>m>=x.start&&m<x.end);
    const next=active?active.end:null;
    $("statusCard").classList.toggle("off",!!(active&&active.off));
    setText("statusTitle",active&&active.off?"Немає світла":"Є світло");
    setText("statusCaption","ЗА ОПРИЛЮДНЕНИМ ГРАФІКОМ");
    setText("countLabel",next==null?"На сьогодні":"До "+(active&&active.off?"увімкнення":"вимкнення"));
    setText("countdown",countdown(next));
    setText("statusFoot",next==null?"На сьогодні більше немає оприлюднених подій":(active&&active.off?"Очікуване увімкнення":"Вимкнення очікується")+" о "+fmt(next%1440));
    const upcoming=ps.filter(x=>x.end>m);
    $("homeIntervals").innerHTML=upcoming.length?upcoming.map(x=>row(x,m)).join(""):'<div class="no-periods">На сьогодні більше немає майбутніх періодів.</div>';
    $("periods").innerHTML=$("homeIntervals").innerHTML;
    setText("scheduleSummary","Черга "+queue+" · поточні та майбутні періоди");
  }
  const tm=message(tomorrowData,tomorrow);
  setText("tomorrowHeading","Графік на "+dateLabel(tomorrow));
  $("tomorrowIntervals").innerHTML=tps?tps.map(x=>row(x,-1)).join(""):'<div class="no-periods">'+tm+'</div>';
  setText("nextDayHeadingSchedule","Графік на "+dateLabel(tomorrow));
  setText("nextDayMessageSchedule",tm);
  $("nextDayPeriodsSchedule").innerHTML=tps?tps.map(x=>row(x,-1)).join(""):"";
}
function renderQueueOptions(){$("queueGrid").innerHTML=QUEUES.map(q=>'<button class="queue-option '+(q===queue?"active":"")+'" data-q="'+q+'">'+q+"</button>").join("");document.querySelectorAll("[data-q]").forEach(b=>b.onclick=()=>setQueue(b.dataset.q));}
function setQueue(q){queue=q;localStorage.setItem("svitlo.queue",q);$("queueModal").hidden=true;render();renderQueueOptions();syncPushSubscription().catch(()=>{});}
function openQueue(){$("queueModal").hidden=false;renderQueueOptions();}
$("queueChip").onclick=openQueue;$("queueSetting").onclick=openQueue;$("closeModal").onclick=()=>$("queueModal").hidden=true;$("queueModal").onclick=e=>{if(e.target===$("queueModal"))$("queueModal").hidden=true;};
document.querySelectorAll(".nav-item").forEach(b=>b.onclick=()=>{document.querySelectorAll(".nav-item").forEach(x=>x.classList.toggle("selected",x===b));document.querySelectorAll(".screen").forEach(x=>x.classList.toggle("active",x.id===b.dataset.screen));});
$("settingsBtn").onclick=()=>document.querySelector('[data-screen="settingsScreen"]').click();
["notifyToggle","off30","on30","changed"].forEach(id=>{const e=$(id),k="svitlo."+id;e.checked=localStorage.getItem(k)===null?e.checked:localStorage.getItem(k)==="true";e.onchange=()=>{localStorage.setItem(k,e.checked);if(id==="notifyToggle"&&e.checked)enablePush().catch(err=>{e.checked=false;localStorage.setItem(k,"false");alert(err.message||"Не вдалося увімкнути сповіщення.");});else syncPushSubscription().catch(()=>{});};});
function pushSettings(){return {enabled:$("notifyToggle").checked,off30:$("off30").checked,on30:$("on30").checked,changed:$("changed").checked};}
function appServerKey(s){const p=s.replace(/-/g,"+").replace(/_/g,"/");const raw=atob(p+"=".repeat((4-p.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function syncPushSubscription(){
  if(!("serviceWorker" in navigator)||!("PushManager" in window))return;
  const reg=await navigator.serviceWorker.ready,sub=await reg.pushManager.getSubscription();
  if(!sub)return;
  await fetch(API_BASE+"/api/push/subscribe",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({subscription:sub.toJSON(),queue,settings:pushSettings()})});
}
async function enablePush(){
  if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("Цей браузер не підтримує push-сповіщення.");
  const permission=await Notification.requestPermission();
  if(permission!=="granted")throw new Error("Дозволь сповіщення у налаштуваннях браузера.");
  const keyResponse=await fetch(API_BASE+"/api/push/vapid-public",{cache:"no-store"});
  if(!keyResponse.ok)throw new Error("Сервер push-сповіщень ще налаштовується.");
  const {publicKey}=await keyResponse.json();
  const reg=await navigator.serviceWorker.ready;
  let sub=await reg.pushManager.getSubscription();
  if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:appServerKey(publicKey)});
  const response=await fetch(API_BASE+"/api/push/subscribe",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({subscription:sub.toJSON(),queue,settings:pushSettings()})});
  if(!response.ok)throw new Error("Не вдалося зберегти підписку на сповіщення.");
  alert("Сповіщення увімкнено.");
}
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;$("installBtn").hidden=false;});
$("installBtn").onclick=async()=>{if(!deferredInstall)return;deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;$("installBtn").hidden=true;};
if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));
refresh();setInterval(render,1000);setInterval(refresh,300000);