import { api } from "./api-client.js";

(() => {
  const VAPID_PUBLIC_KEY = "BGByls8l4ilAjdfwrQ0csU-E_eZL6v_q0FOQQ7XDnZ1WShaP4xsELjra9yFx7AHu7AFMZ2kSKMB1XEQeL1vrJO0";
  const labels = {
    friend_requests: ["Заявки в друзья", "Когда кто-то хочет добавить тебя в друзья"],
    friend_accepted: ["Принятие заявки", "Когда твою заявку принимают"],
    admin_bug_reports: ["Сообщения об ошибках", "Только для администраторов: новые обращения об ошибках"],
    password_reset_requests: ["Восстановление паролей", "Только для администраторов: новые запросы на сброс пароля"],
  };
  const css = `
    #gorizont-notify-launch[hidden]{display:none!important}
    #gorizont-notify-launch{position:relative;z-index:5;display:inline-flex;align-items:center;gap:7px;padding:9px 11px;border:0;border-radius:11px;background:transparent;color:#31433d;font:700 13px Inter,Arial,sans-serif;cursor:pointer;white-space:nowrap}
    #gorizont-notify-launch:hover{background:#e8f1e9}
    #gorizont-notify-launch .gn-bell{font-size:16px;line-height:1}
    #gorizont-notify-count{min-width:17px;height:17px;padding:0 4px;border-radius:20px;background:#f36f3d;color:#fff;font:700 10px/17px Inter,Arial;text-align:center}
    #gorizont-notify-overlay{position:fixed;inset:0;z-index:10000;background:#17271f70;display:none;align-items:center;justify-content:center;padding:16px}
    #gorizont-notify-overlay.open{display:flex}
    #gorizont-notify-dialog{width:min(520px,100%);max-height:min(760px,88dvh);overflow:auto;background:#fffaf0;border:1px solid #e8dfcc;border-radius:22px;padding:20px;color:#314638;box-shadow:0 18px 60px #10271d40;font-family:Inter,Arial,sans-serif}
    #gorizont-notify-dialog h2{margin:0;font-size:21px}
    .gn-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
    .gn-close{border:0;background:#e9eee5;color:#315846;border-radius:50%;width:34px;height:34px;font-size:20px;cursor:pointer}
    .gn-actions{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 14px}
    .gn-btn{border:0;border-radius:999px;padding:9px 13px;background:#315846;color:white;font-weight:700;cursor:pointer}
    .gn-btn.secondary{background:#e8eee6;color:#315846}
    .gn-btn:disabled{opacity:.55;cursor:wait}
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
  let user = null, preferences = null, view = "list", pollTimer = null, mounted = false;
  let launch, overlay, content, count, style;

  function setCount(value) {
    if (!count) return;
    const unread = Number(value) || 0;
    count.textContent = unread > 99 ? "99+" : String(unread);
    count.hidden = unread <= 0;
  }
  function showError(message) { if (content) content.textContent = message; }

  function ensureMounted() {
    if (mounted) return;
    style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);

    launch = document.createElement("button");
    launch.id = "gorizont-notify-launch";
    launch.type = "button";
    launch.hidden = true;
    launch.setAttribute("aria-label", "Уведомления");
    launch.title = "Уведомления";
    launch.innerHTML = '<span class="gn-bell" aria-hidden="true">🔔</span><span class="gn-launch-label">Уведомления</span>';
    count = document.createElement("span");
    count.id = "gorizont-notify-count";
    count.hidden = true;
    count.textContent = "0";
    launch.appendChild(count);

    overlay = document.createElement("div");
    overlay.id = "gorizont-notify-overlay";
    overlay.innerHTML = '<section id="gorizont-notify-dialog" role="dialog" aria-modal="true" aria-labelledby="gn-title"><div class="gn-head"><h2 id="gn-title">Уведомления</h2><button class="gn-close" type="button" aria-label="Закрыть">×</button></div><div class="gn-actions"><button class="gn-btn secondary" id="gn-settings" type="button">Настроить</button><button class="gn-btn secondary" id="gn-read-all" type="button">Отметить всё прочитанным</button></div><div id="gn-content" class="gn-list"><div class="gn-empty">Загружаем уведомления…</div></div></section>';
    document.body.append(launch, overlay);
    content = overlay.querySelector("#gn-content");
    launch.addEventListener("click", showList);
    overlay.querySelector(".gn-close").addEventListener("click", close);
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
    overlay.querySelector("#gn-settings").addEventListener("click", showSettings);
    overlay.querySelector("#gn-read-all").addEventListener("click", markAllRead);
    // Notifications belong only in the site's navigation. Never fall back
    // to a floating body-level button on standalone game/content pages.
    const menuLinks = document.querySelector("#menu .menu-links");
    if (!menuLinks) {
      launch.remove();
      overlay.remove();
      style.remove();
      launch = overlay = content = count = style = null;
      return;
    }
    menuLinks.appendChild(launch);
    launch.hidden = false;
    mounted = true;
  }

  function unmount() {
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = null;
    launch?.remove(); overlay?.remove(); style?.remove();
    launch = overlay = content = count = style = null;
    preferences = null; user = null; mounted = false;
  }
  function close() { overlay?.classList.remove("open"); }

  async function resolveIdentity() {
    try {
      const session = await api.me();
      const participant = session?.participant;
      const staff = session?.staff;
      const id = participant?.id || staff?.user_id;
      if (!id) { unmount(); return; }
      const nextUser = { id, isAdmin: staff?.is_active === true && staff?.role === "admin" };
      if (user?.id !== nextUser.id) unmount();
      user = nextUser;
      ensureMounted();
      await refreshCount();
      if (!pollTimer) {
        pollTimer = window.setInterval(async () => {
          if (document.visibilityState === "hidden" || !user) return;
          if (overlay?.classList.contains("open") && view === "list") {
            await loadList();
            return;
          }
          await refreshCount();
        }, 300000);
      }
    } catch { unmount(); }
  }

  async function refreshCount() {
    if (!user) return null;
    try {
      const result = await api.notificationCount();
      setCount(result.unread_count);
      return result;
    } catch { return null; }
  }

  async function showList() {
    if (!overlay) return;
    overlay.classList.add("open");
    view = "list";
    await loadList();
  }

  async function loadList() {
    if (!user || !content) return;
    content.innerHTML = '<div class="gn-empty">Загружаем уведомления…</div>';
    try {
      const result = await api.notifications();
      setCount(result.unread_count);
      const notices = Array.isArray(result.notifications) ? result.notifications : [];
      content.replaceChildren();
      if (!notices.length) {
        const empty = document.createElement("div");
        empty.className = "gn-empty";
        empty.textContent = "Пока уведомлений нет. Здесь появятся заявки в друзья и ответы на обращения.";
        content.appendChild(empty);
        return;
      }
      notices.forEach(item => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "gn-item" + (item.read_at ? "" : " unread");
        const title = document.createElement("strong");
        title.textContent = item.title || "Уведомление";
        const body = document.createElement("span");
        body.textContent = item.body || "";
        const date = document.createElement("small");
        date.textContent = item.created_at
          ? new Date(item.created_at).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })
          : "";
        button.append(title, body, date);
        button.addEventListener("click", async () => {
          if (!item.read_at) {
            button.disabled = true;
            try { await api.markNotificationRead(item.id); }
            catch {
              button.disabled = false;
              alert("Не удалось отметить уведомление прочитанным. Попробуй ещё раз.");
              return;
            }
          }
          if (item.link) {
            try {
              const target = new URL(item.link, document.baseURI);
              window.location.href = target.origin === window.location.origin ? target.href : "/";
            } catch { window.location.href = "/"; }
          } else await loadList();
        });
        content.appendChild(button);
      });
    } catch (error) {
      showError("Не удалось загрузить уведомления. " + (error?.message || ""));
    }
  }

  async function markAllRead() {
    if (!user) return;
    const button = overlay.querySelector("#gn-read-all");
    button.disabled = true;
    try { await api.markAllNotificationsRead(); await loadList(); }
    catch (error) { alert("Не удалось отметить уведомления прочитанными. " + (error?.message || "")); }
    finally { button.disabled = false; }
  }

  async function loadPreferences() {
    const result = await api.notificationPreferences();
    preferences = result.preferences || {};
  }
  async function savePreference(key, value) {
    const result = await api.updateNotificationPreference(key, value);
    preferences = result.preferences || { ...preferences, [key]: value };
  }
  function urlBase64ToUint8Array(value) {
    const padding = "=".repeat((4 - value.length % 4) % 4);
    const raw = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from([...raw].map(char => char.charCodeAt(0)));
  }

  async function enablePush() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      throw new Error("Этот браузер не поддерживает push-уведомления.");
    }
    if (!window.isSecureContext) throw new Error("Для push-уведомлений нужен защищённый адрес сайта.");
    if (Notification.permission === "denied") throw new Error("Разрешение на уведомления заблокировано в настройках браузера.");
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") throw new Error("Браузер не разрешил отправлять уведомления.");
    const scope = new URL("./", document.baseURI);
    const registration = await navigator.serviceWorker.register(new URL("./sw.js", document.baseURI).href, {
      scope: scope.pathname, updateViaCache: "none",
    });
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await api.savePushSubscription({
      endpoint: subscription.endpoint,
      keys: subscription.toJSON().keys || {},
      user_agent: navigator.userAgent,
    });
  }

  async function disablePush() {
    const scope = new URL("./", document.baseURI);
    const registration = await navigator.serviceWorker.getRegistration(scope.href);
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    if (subscription) {
      await api.removePushSubscription(subscription.endpoint);
      await subscription.unsubscribe();
    } else await api.updateNotificationPreference("push_enabled", false);
  }

  async function showSettings() {
    if (!content) return;
    view = "settings";
    content.replaceChildren();
    const loadingMessage = document.createElement("div");
    loadingMessage.className = "gn-empty";
    loadingMessage.textContent = "Загружаем настройки…";
    content.appendChild(loadingMessage);
    try {
      await loadPreferences();
      content.replaceChildren();
      Object.entries(labels).forEach(([key, details]) => {
        if (["admin_bug_reports", "password_reset_requests"].includes(key) && !user?.isAdmin) return;
        const row = document.createElement("label");
        row.className = "gn-setting";
        const text = document.createElement("span");
        text.append(document.createTextNode(details[0]));
        const small = document.createElement("small");
        small.textContent = details[1];
        text.appendChild(small);
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = preferences[key] !== false;
        input.addEventListener("change", async () => {
          const previous = !input.checked;
          input.disabled = true;
          try { await savePreference(key, input.checked); }
          catch (error) {
            input.checked = previous;
            alert("Не удалось сохранить настройку: " + (error?.message || ""));
          } finally { input.disabled = false; }
        });
        row.append(text, input);
        content.appendChild(row);
      });

      const pushBox = document.createElement("div");
      pushBox.className = "gn-push";
      const pushText = document.createElement("span");
      pushText.innerHTML = "<strong>Уведомления браузера</strong><small>Приходят, даже когда сайт закрыт</small>";
      const pushButton = document.createElement("button");
      pushButton.type = "button";
      pushButton.className = "gn-btn" + (preferences.push_enabled ? " secondary" : "");
      pushButton.textContent = preferences.push_enabled ? "Выключить" : "Включить";
      pushButton.addEventListener("click", async () => {
        pushButton.disabled = true;
        try {
          if (preferences.push_enabled) await disablePush();
          else await enablePush();
          await showSettings();
        } catch (error) {
          alert("Не удалось настроить push-уведомления: " + (error?.message || ""));
          pushButton.disabled = false;
        }
      });
      pushBox.append(pushText, pushButton);
      content.appendChild(pushBox);
      const note = document.createElement("p");
      note.className = "gn-note";
      note.textContent = "Настройки сохраняются в аккаунте и действуют на всех устройствах. Для iPhone сначала добавь сайт на экран «Домой», затем открой его оттуда и разреши уведомления.";
      content.appendChild(note);
    } catch (error) {
      showError("Не удалось загрузить настройки. " + (error?.message || ""));
    }
  }

  function refreshVisibleState() {
    if (!user || document.visibilityState === "hidden") return;
    if (overlay?.classList.contains("open") && view === "list") void loadList();
    else void refreshCount();
  }
  document.addEventListener("visibilitychange", refreshVisibleState);
  window.addEventListener("focus", refreshVisibleState);

  window.addEventListener("gorizont:auth-changed", event => {
    if (event.detail?.participant || event.detail?.user) void resolveIdentity();
    else unmount();
  });
  void resolveIdentity();
})();
