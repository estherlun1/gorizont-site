import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
(() => {
  const SUPABASE_URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
  const SUPABASE_KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "gorizont-auth-session" }
  });
  const css = `
    #gorizont-notify-launch[hidden]{display:none!important}
    #gorizont-notify-launch{position:relative;z-index:5;display:inline-flex;align-items:center;gap:7px;padding:9px 11px;border:0;border-radius:11px;background:transparent;color:#31433d;font:700 13px Inter,Arial,sans-serif;cursor:pointer;box-shadow:none;white-space:nowrap}
    #gorizont-notify-launch:hover{background:#e8f1e9}
    #gorizont-notify-launch .gn-bell{font-size:16px;line-height:1}
    #gorizont-notify-launch .gn-launch-label{display:inline}
    #gorizont-notify-count{position:static;min-width:17px;height:17px;padding:0 4px;border-radius:20px;background:#f36f3d;color:#fff;font:700 10px/17px Inter,Arial;text-align:center}
    #gorizont-notify-overlay{position:fixed;inset:0;z-index:10000;background:#17271f70;display:none;align-items:center;justify-content:center;padding:16px}
    #gorizont-notify-overlay.open{display:flex}
    #gorizont-notify-dialog{width:min(520px,100%);max-height:min(760px,88dvh);overflow:auto;background:#fffaf0;border:1px solid #e8dfcc;border-radius:22px;padding:20px;color:#314638;box-shadow:0 18px 60px #10271d40;font-family:Inter,Arial,sans-serif}
    #gorizont-notify-dialog h2{margin:0;font-size:21px}
    .gn-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
    .gn-close{border:0;background:#e9eee5;color:#315846;border-radius:50%;width:34px;height:34px;font-size:20px;cursor:pointer}
    .gn-actions{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 14px}
    .gn-btn{border:0;border-radius:999px;padding:9px 13px;background:#315846;color:white;font-weight:700;cursor:pointer}
    .gn-btn.secondary{background:#e8eee6;color:#315846}
    .gn-list{display:grid;gap:8px}
    .gn-item{display:block;width:100%;text-align:left;border:1px solid #e6e3d8;background:#fff;border-radius:13px;padding:12px;color:#314638;cursor:pointer}
    .gn-item.unread{border-color:#f0a27d;background:#fff8f2}
    .gn-item strong{display:block;font-size:13px;margin-bottom:4px}
    .gn-item span{display:block;font-size:12px;line-height:1.45}
    .gn-item small{display:block;color:#839083;font-size:10px;margin-top:7px}
    .gn-empty{padding:24px 12px;text-align:center;color:#71816c;font-size:13px}
    .gn-setting{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;border-bottom:1px solid #e6e3d8;font-size:13px}
    .gn-setting small{display:block;color:#819080;font-size:11px;margin-top:3px;line-height:1.4}
    .gn-setting input{width:19px;height:19px;accent-color:#315846;flex:0 0 auto}
    .gn-note{font-size:11px;line-height:1.5;color:#778477;margin:14px 0 0}
    .gn-push{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px;margin:12px 0 4px;border:1px solid #dfe7dc;border-radius:14px;background:#f4f7f0}
    .gn-push strong{display:block;font-size:13px}.gn-push small{display:block;color:#778477;font-size:11px;line-height:1.4;margin-top:4px}
    @media(max-width:600px){#gorizont-notify-launch{padding:9px 8px;font-size:12px}#gorizont-notify-dialog{padding:16px;border-radius:18px}}
  `;
  const style=document.createElement("style");style.textContent=css;document.head.appendChild(style);
  const launch=document.createElement("button");launch.id="gorizont-notify-launch";launch.type="button";launch.hidden=true;launch.setAttribute("aria-label","Уведомления");launch.title="Уведомления";launch.innerHTML='<span class="gn-bell" aria-hidden="true">🔔</span><span class="gn-launch-label">Уведомления</span>';
  const count=document.createElement("span");count.id="gorizont-notify-count";count.hidden=true;count.textContent="0";launch.appendChild(count);
  const overlay=document.createElement("div");overlay.id="gorizont-notify-overlay";
  overlay.innerHTML='<section id="gorizont-notify-dialog" role="dialog" aria-modal="true" aria-labelledby="gn-title"><div class="gn-head"><h2 id="gn-title">Уведомления</h2><button class="gn-close" type="button" aria-label="Закрыть">×</button></div><div class="gn-actions"><button class="gn-btn secondary" id="gn-settings" type="button">Настроить</button><button class="gn-btn secondary" id="gn-read-all" type="button">Отметить всё прочитанным</button></div><div id="gn-content" class="gn-list"><div class="gn-empty">Загружаем уведомления…</div></div></section>';
  document.body.append(launch,overlay);
  const dialog=overlay.querySelector("#gorizont-notify-dialog"), content=overlay.querySelector("#gn-content");
  let user=null, preferences=null, view="list", busy=false;
  const labels={
    friend_requests:["Заявки в друзья","Когда кто-то хочет добавить тебя в друзья"],
    friend_accepted:["Принятие заявки","Когда твою заявку принимают"],
    admin_bug_reports:["Сообщения об ошибках","Только для администраторов: новые обращения об ошибках"]
  };
  function setCount(n){count.textContent=n>99?"99+":String(n);count.hidden=!n;}
  function show(){overlay.classList.add("open");view="list";loadList();}
  function close(){overlay.classList.remove("open");}
  async function session(){const {data,error}=await supabase.auth.getSession();if(error||!data.session)return null;return data.session;}
  async function refreshCount(){
    if(!user)return;
    const {count:n,error}=await supabase.from("notifications").select("id",{count:"exact",head:true}).is("read_at",null);
    if(!error)setCount(n||0);
  }
  async function loadList(){
    content.innerHTML='<div class="gn-empty">Загружаем уведомления…</div>';
    const {data,error}=await supabase.from("notifications").select("id,type,title,body,link,read_at,created_at").order("created_at",{ascending:false}).limit(30);
    if(error){content.textContent="Не удалось загрузить уведомления. "+error.message;return;}
    content.replaceChildren();
    if(!data?.length){const empty=document.createElement("div");empty.className="gn-empty";empty.textContent="Пока уведомлений нет. Здесь появятся заявки в друзья и ответы на обращения.";content.appendChild(empty);}
    (data||[]).forEach(item=>{
      const btn=document.createElement("button");btn.type="button";btn.className="gn-item"+(item.read_at?"":" unread");
      const title=document.createElement("strong");title.textContent=item.title;
      const body=document.createElement("span");body.textContent=item.body||"";
      const date=document.createElement("small");date.textContent=new Date(item.created_at).toLocaleString("ru-RU",{day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"});
      btn.append(title,body,date);
      btn.addEventListener("click",async()=>{
        if(!item.read_at)await supabase.from("notifications").update({read_at:new Date().toISOString()}).eq("id",item.id);
        if(item.link){const href=item.link.startsWith("/")?item.link:"/";window.location.href=href;}else{await loadList();}
      });
      content.appendChild(btn);
    });
    await refreshCount();
  }
  async function loadPreferences(){
    const {data,error}=await supabase.from("notification_preferences").select("*").eq("user_id",user.id).maybeSingle();
    if(error)throw error;
    if(data){preferences=data;return;}
    const {data:created,error:createError}=await supabase.from("notification_preferences").upsert({user_id:user.id}).select("*").single();
    if(createError)throw createError;preferences=created;
  }
  async function savePreference(key,value){
    const patch={user_id:user.id,[key]:value,updated_at:new Date().toISOString()};
    const {error}=await supabase.from("notification_preferences").upsert(patch,{onConflict:"user_id"});
    if(error)throw error;
    preferences={...preferences,...patch};
  }
  const VAPID_PUBLIC_KEY="BGByls8l4ilAjdfwrQ0csU-E_eZL6v_q0FOQQ7XDnZ1WShaP4xsELjra9yFx7AHu7AFMZ2kSKMB1XEQeL1vrJO0";
  function urlBase64ToUint8Array(value){
    const padding="=".repeat((4-value.length%4)%4);
    const raw=atob((value+padding).replace(/-/g,"+").replace(/_/g,"/"));
    return Uint8Array.from([...raw].map(ch=>ch.charCodeAt(0)));
  }
  async function enablePush(){
    if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)){
      throw new Error("Этот браузер не поддерживает push-уведомления.");
    }
    if(Notification.permission==="denied")throw new Error("Разрешение на уведомления заблокировано в настройках браузера.");
    const permission=Notification.permission==="granted"?"granted":await Notification.requestPermission();
    if(permission!=="granted")throw new Error("Браузер не разрешил отправлять уведомления.");
    const swUrl=new URL("./sw.js",document.baseURI);
    const registration=await navigator.serviceWorker.register(swUrl.href,{scope:new URL("./",document.baseURI).pathname,updateViaCache:"none"});
    await navigator.serviceWorker.ready;
    const activeRegistration=await navigator.serviceWorker.getRegistration(new URL("./",document.baseURI).href);
    if(!activeRegistration?.active)throw new Error("Сервис-воркер ещё запускается. Подожди несколько секунд и попробуй снова.");
    let subscription=await activeRegistration.pushManager.getSubscription();
    if(!subscription){
      subscription=await activeRegistration.pushManager.subscribe({
        userVisibleOnly:true,
        applicationServerKey:urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    const json=subscription.toJSON();
    const {error}=await supabase.from("push_subscriptions").upsert({
      user_id:user.id,
      endpoint:subscription.endpoint,
      p256dh:json.keys?.p256dh,
      auth:json.keys?.auth,
      user_agent:navigator.userAgent,
      updated_at:new Date().toISOString()
    },{onConflict:"endpoint"});
    if(error)throw error;
    await savePreference("push_enabled",true);
  }
  async function disablePush(){
    const registration=await navigator.serviceWorker.getRegistration("./");
    const subscription=registration?await registration.pushManager.getSubscription():null;
    if(subscription){
      await supabase.from("push_subscriptions").delete().eq("endpoint",subscription.endpoint);
      await subscription.unsubscribe();
    }
    await savePreference("push_enabled",false);
  }
  async function showSettings(){
    view="settings";content.replaceChildren();
    const loading=document.createElement("div");loading.className="gn-empty";loading.textContent="Загружаем настройки…";content.appendChild(loading);
    try{await loadPreferences();content.replaceChildren();
      Object.entries(labels).forEach(([key,[title,desc]])=>{
        if(key==="admin_bug_reports"&&!user.isAdmin)return;
        const row=document.createElement("label");row.className="gn-setting";
        const text=document.createElement("span");text.append(document.createTextNode(title));
        const small=document.createElement("small");small.textContent=desc;text.appendChild(small);
        const input=document.createElement("input");input.type="checkbox";input.checked=preferences[key]!==false;
        input.addEventListener("change",async()=>{input.disabled=true;try{await savePreference(key,input.checked);if(input.checked&&key!=="admin_bug_reports"){await savePreference("developer_replies",true);}}catch(e){input.checked=!input.checked;alert("Не удалось сохранить настройку: "+e.message);}finally{input.disabled=false;}});
        row.append(text,input);content.appendChild(row);
      });
      const pushBox=document.createElement("div");pushBox.className="gn-push";
      const pushText=document.createElement("span");pushText.innerHTML="<strong>Уведомления браузера</strong><small>Приходят, даже когда сайт закрыт</small>";
      const pushButton=document.createElement("button");pushButton.type="button";pushButton.className="gn-btn"+(preferences.push_enabled?" secondary":"");
      pushButton.textContent=preferences.push_enabled?"Выключить":"Включить";
      pushButton.addEventListener("click",async()=>{
        pushButton.disabled=true;
        try{
          if(preferences.push_enabled)await disablePush();else await enablePush();
          await showSettings();
        }catch(e){alert("Не удалось настроить push-уведомления: "+e.message);pushButton.disabled=false;}
      });
      pushBox.append(pushText,pushButton);content.appendChild(pushBox);
      const note=document.createElement("p");note.className="gn-note";
      note.textContent="Настройки сохраняются в аккаунте и действуют на всех устройствах. Для iPhone сначала добавь сайт на экран «Домой», затем открой его оттуда и разреши уведомления.";
      content.appendChild(note);
    }catch(e){content.textContent="Не удалось загрузить настройки. "+e.message;}
  }
  launch.addEventListener("click",show);
  overlay.querySelector(".gn-close").addEventListener("click",close);
  overlay.addEventListener("click",e=>{if(e.target===overlay)close();});
  document.addEventListener("keydown",e=>{if(e.key==="Escape")close();});
  overlay.querySelector("#gn-settings").addEventListener("click",showSettings);
  overlay.querySelector("#gn-read-all").addEventListener("click",async()=>{
    await supabase.from("notifications").update({read_at:new Date().toISOString()}).is("read_at",null);
    await loadList();
  });
  session().then(async s=>{
    if(!s){launch.remove();overlay.remove();style.remove();return;}
    user={id:s.user.id,isAdmin:false};
    const {data:staff}=await supabase.from("staff_profiles").select("role,is_active").eq("user_id",user.id).maybeSingle();
    user.isAdmin=!!staff?.is_active&&staff.role==="admin";
    const menuLinks=document.querySelector("#menu .menu-links");
    if(menuLinks){menuLinks.appendChild(launch);}else{launch.hidden=false;}
    launch.hidden=false;await refreshCount();
    supabase.channel("gorizont-notifications-"+user.id)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"notifications",filter:"user_id=eq."+user.id},async()=>{
        await refreshCount();
        if(overlay.classList.contains("open")&&view==="list")await loadList();
      }).subscribe();
  });
})();