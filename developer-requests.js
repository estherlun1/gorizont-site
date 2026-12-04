import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
(() => {
 const URL="https://jrvukdqqrmfjbtskrayy.supabase.co";
 const KEY="sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
 const supabase=createClient(URL,KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:"gorizont-auth-session"}});
 const css=`
 #devHelpButton{position:static;z-index:auto;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;border:0;border-radius:12px;background:#f36f3d;color:#fff;padding:11px 16px;font:700 12px Inter,system-ui;box-shadow:none;cursor:pointer;white-space:nowrap;transition:background .2s,transform .2s}#devHelpButton:hover{background:#e85c2d;transform:translateY(-1px)}.site-footer #devHelpButton{margin-left:auto}
 #devHelpShade{position:fixed;inset:0;z-index:10020;background:#15251dcc;display:none;align-items:center;justify-content:center;padding:14px}
 #devHelpShade.open{display:flex}
 #devHelpDialog{width:min(650px,100%);max-height:min(90svh,900px);overflow:auto;background:#fffaf1;border-radius:24px;padding:clamp(18px,4vw,30px);box-shadow:0 24px 70px #0004;color:#20302d;font-family:Inter,system-ui}
 #devHelpDialog h2{font:700 30px Oswald,Inter,sans-serif;margin:0 40px 8px 0}
 #devHelpDialog p{line-height:1.55}
 #devHelpClose{float:right;border:0;background:#e9eee7;border-radius:50%;width:38px;height:38px;font-size:23px;cursor:pointer}
 #devHelpDialog label{display:grid;gap:6px;font-size:13px;font-weight:700;margin:12px 0}
 #devHelpDialog input,#devHelpDialog select,#devHelpDialog textarea{width:100%;font:inherit;padding:12px;border:1px solid #d8e0d7;border-radius:12px;background:white;color:#20302d}
 #devHelpDialog textarea{min-height:110px;resize:vertical}
 #devHelpDialog button.primary{border:0;border-radius:999px;background:#f36f3d;color:white;font-weight:700;padding:12px 18px;cursor:pointer}
 #devHelpDialog button:disabled{opacity:.55}
 #devHelpStatus{min-height:22px;font-size:13px;color:#47734f}
 .devHosts{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 14px}
 .devHosts a{font-size:12px;font-weight:700;color:#315b43;background:#e9f1e8;padding:8px 10px;border-radius:10px;text-decoration:none}
 .devSmall{font-size:12px;color:#68766e}
 .devRequest{border:1px solid #e3e8de;border-radius:15px;padding:13px;margin:10px 0;background:#fff}
 .devRequest strong{display:block;margin-bottom:4px}
 .devReply{border-left:3px solid #e9a06e;padding:7px 10px;margin:8px 0;background:#fff7ed;border-radius:0 8px 8px 0;font-size:13px}
 @media(max-width:600px){#devHelpButton{right:12px;bottom:calc(88px + env(safe-area-inset-bottom));padding:12px 15px;font-size:12px}}
 `;
 const style=document.createElement("style");style.textContent=css;document.head.append(style);
 const button=document.createElement("button");button.id="devHelpButton";button.type="button";button.textContent="Связаться с разработчиком";button.hidden=true;const footer=document.querySelector(".site-footer");(footer||document.body).append(button);
 const shade=document.createElement("div");shade.id="devHelpShade";shade.innerHTML=`
 <section id="devHelpDialog" role="dialog" aria-modal="true" aria-labelledby="devHelpTitle">
 <button id="devHelpClose" type="button" aria-label="Закрыть">×</button>
 <h2 id="devHelpTitle">Связь с разработчиком</h2>
 <p class="devSmall">Нашёл ошибку, хочешь предложить идею или задать вопрос? Напиши нам — мы прочитаем обращение и ответим здесь.</p>
 <form id="devHelpForm">
 <label>Тип обращения<select name="category" required><option value="bug">Сообщить об ошибке</option><option value="idea">Предложить идею</option><option value="question">Задать вопрос</option><option value="other">Другое</option></select></label>
 <label>Тема<input name="topic" minlength="3" maxlength="120" placeholder="Коротко о чём обращение" required></label>
 <label>Описание<textarea name="description" minlength="10" maxlength="3000" placeholder="Расскажи подробнее, что произошло или что ты предлагаешь…" required></textarea></label>
 <label>Ссылка на фото или видео (необязательно)<input name="attachment_url" type="url" maxlength="1000" placeholder="https://…"></label>
 <div class="devSmall">Сначала загрузи файл, затем скопируй ссылку. Выбирай доступ «по ссылке».</div>
 <div class="devHosts"><a href="https://disk.yandex.ru/" target="_blank" rel="noopener noreferrer">Яндекс Диск ↗</a><a href="https://cloud.mail.ru/" target="_blank" rel="noopener noreferrer">Облако Mail ↗</a><a href="https://rutube.ru/" target="_blank" rel="noopener noreferrer">RUTUBE · видео ↗</a></div>
 <p class="devSmall">Не загружай личные данные и фотографии других детей без разрешения. Ссылка должна открываться по ссылке.</p>
 <button class="primary" type="submit">Отправить обращение</button><div id="devHelpStatus" role="status" aria-live="polite"></div>
 </form>
 <h3>Мои обращения</h3><div id="devHelpMine" class="devSmall">Загружаем…</div>
 </section>`;
 document.body.append(shade);
 const $=id=>document.getElementById(id);
 async function api(payload){
  const {data:{session}}=await supabase.auth.getSession();if(!session)throw new Error("Сначала войди в аккаунт.");
  const res=await fetch(URL+"/functions/v1/developer-requests",{method:"POST",headers:{"Content-Type":"application/json","apikey":KEY,"Authorization":"Bearer "+session.access_token},body:JSON.stringify(payload)});
  const data=await res.json().catch(()=>({}));if(!res.ok||data.error)throw new Error(data.error||"Не удалось выполнить запрос");return data;
 }
 const statusNames={new:"Новое",in_progress:"В работе",fixed:"Исправлено",rejected:"Не подтверждено"};
 const categoryNames={bug:"Ошибка",idea:"Идея",question:"Вопрос",other:"Другое"};
 function renderMine(data){
  const root=$("devHelpMine");root.replaceChildren();
  if(!data.requests.length){root.textContent="Пока обращений нет.";return;}
  data.requests.forEach(item=>{
   const card=document.createElement("article");card.className="devRequest";
   const title=document.createElement("strong");title.textContent=item.topic;card.append(title);
   const meta=document.createElement("div");meta.className="devSmall";meta.textContent=(categoryNames[item.category]||"Обращение")+" · "+(statusNames[item.status]||item.status)+" · "+new Date(item.created_at).toLocaleString("ru-RU");card.append(meta);
   const desc=document.createElement("p");desc.textContent=item.description;card.append(desc);
   if(item.attachment_url){const a=document.createElement("a");a.href=item.attachment_url;a.target="_blank";a.rel="noopener noreferrer";a.textContent="Открыть вложение ↗";card.append(a);}
   if(item.admin_note){const note=document.createElement("p");note.className="devSmall";note.textContent="Комментарий администрации: "+item.admin_note;card.append(note);}
   (data.replies||[]).filter(r=>r.request_id===item.id).forEach(r=>{const reply=document.createElement("div");reply.className="devReply";reply.textContent="Ответ разработчика: "+r.message;card.append(reply);});
   root.append(card);
  });
 }
 async function refreshMine(){try{renderMine(await api({action:"mine"}));}catch(e){$("devHelpMine").textContent=e.message;}}
 button.addEventListener("click",()=>{shade.classList.add("open");$("devHelpStatus").textContent="";void refreshMine();});
 $("devHelpClose").addEventListener("click",()=>shade.classList.remove("open"));
 shade.addEventListener("click",e=>{if(e.target===shade)shade.classList.remove("open");});
 document.addEventListener("keydown",e=>{if(e.key==="Escape")shade.classList.remove("open");});
 $("devHelpForm").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget;if(!form.reportValidity())return;
  const fd=new FormData(form);const submit=form.querySelector('button[type="submit"]');submit.disabled=true;submit.textContent="Отправляем…";$("devHelpStatus").textContent="Отправляем обращение…";
  try{await api({action:"submit",category:fd.get("category"),topic:fd.get("topic"),description:fd.get("description"),attachment_url:fd.get("attachment_url")||null});form.reset();$("devHelpStatus").textContent="Обращение отправлено! Ответ появится здесь.";await refreshMine();}
  catch(err){$("devHelpStatus").textContent=err.message;}
  finally{submit.disabled=false;submit.textContent="Отправить обращение";}
 });
 async function sync(){const {data:{session}}=await supabase.auth.getSession();button.hidden=!session;}
 void sync();supabase.auth.onAuthStateChange(()=>{void sync();});
})();