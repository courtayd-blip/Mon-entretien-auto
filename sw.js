const CACHE='mon-entretien-auto-v22-navigation-lisible';
const CORE=['./','./index.html','./manifest.json','./icon.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;
 const isPage=e.request.mode==='navigate'||new URL(e.request.url).pathname.endsWith('/index.html');
 if(isPage){
  e.respondWith(fetch(e.request,{cache:'no-store'}).then(response=>{if(response.ok)caches.open(CACHE).then(c=>c.put('./index.html',response.clone()));return response}).catch(()=>caches.match('./index.html')));
 }else{
  e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return response})));
 }
});