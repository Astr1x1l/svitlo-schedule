const CACHE="svitlo-live-v4";
const ASSETS=["./","./index.html","./styles.css?v=4","./app.js?v=4","./manifest.webmanifest","./icons/icon-192.png","./icons/icon-512.png"];
self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(u.origin!==location.origin||e.request.method!=="GET")return;if(u.pathname.includes("/api/"))return;e.respondWith(fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy));}return r;}).catch(()=>caches.match(e.request).then(hit=>hit||caches.match("./index.html"))));});

self.addEventListener("push",event=>{
  let data={title:"Світло",body:"Оновлено інформацію про графік.",url:"/"};
  try{if(event.data)data={...data,...event.data.json()}}catch{}
  event.waitUntil(self.registration.showNotification(data.title||"Світло",{
    body:data.body||"Є оновлення графіка.",icon:"./icons/icon-192.png",badge:"./icons/icon-192.png",
    tag:data.tag||"svitlo-update",data:{url:data.url||"/"},renotify:false
  }));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const target=new URL(event.notification.data?.url||"/",self.location.origin).href;
  event.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(list=>{
    const existing=list.find(c=>c.url.startsWith(self.location.origin));
    return existing?existing.focus():clients.openWindow(target);
  }));
});
