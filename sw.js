const CACHE='mon-entretien-auto-v32-cloud-save-reliability';
const CACHE_PREFIX='mon-entretien-auto-';
const CORE=['./','./index.html','./manifest.json','./icon.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(CACHE_PREFIX)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;
 const isPage=e.request.mode==='navigate'||new URL(e.request.url).pathname.endsWith('/index.html');
 if(isPage){
  e.respondWith(fetch(e.request,{cache:'no-store'}).then(response=>{if(response.ok)caches.open(CACHE).then(c=>c.put('./index.html',response.clone()));return response}).catch(()=>caches.match('./index.html')));
 }else{
  e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return response})));
 }
});
self.addEventListener('push',event=>{
 let payload={};
 try{payload=event.data?event.data.json():{}}catch{payload={body:event.data?.text()||''}}
 const title=payload.title||'Mon Entretien Auto';
 const options={
  body:payload.body||'Un rappel d’entretien est prévu.',
  icon:'./icon.svg',
  badge:'./icon.svg',
  tag:payload.tag||'mon-entretien-auto-rappel',
  renotify:false,
  data:{url:payload.url||'https://courtayd-blip.github.io/Mon-entretien-auto/'}
 };
 event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=event.notification.data?.url||'https://courtayd-blip.github.io/Mon-entretien-auto/';
 event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
  for(const client of list){if('focus' in client)return client.navigate(target).then(c=>c?.focus())}
  return clients.openWindow(target);
 }));
});
