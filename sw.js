const CACHE_NAME="gorizont-shell-v1";
self.addEventListener("install",event=>{self.skipWaiting();});
self.addEventListener("activate",event=>{event.waitUntil(self.clients.claim());});
self.addEventListener("push",event=>{
 let data={title:"Горизонт",body:"У тебя новое уведомление",url:"./index.html"};
 try{if(event.data)data={...data,...event.data.json()};}catch(_){}
 event.waitUntil(self.registration.showNotification(data.title||"Горизонт",{
  body:data.body||"",icon:"./assets/icon-192.png",badge:"./assets/icon-192.png",
  data:{url:data.url||"./index.html"},tag:data.tag||"gorizont-notification",renotify:false
 }));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||"./index.html",self.location.origin).href;
 event.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(list=>{
  for(const client of list){if(new URL(client.url).origin===self.location.origin){client.navigate(target);return client.focus();}}
  return self.clients.openWindow(target);
 }));
});