import { api } from "./api-client.js";

(() => {
  const path = location.pathname;
  const isHome = path.endsWith("/") || path.endsWith("/index.html");
  let accessMode = "open_all";
  let currentUser = null;
  let modeLoaded = false;

  function userIdentity(value) {
    if (!value) return null;
    if (value.participant || value.staff) return value;
    return { participant: null, staff: value.user_id || value.role ? value : null };
  }

  function isPrivileged(user) {
    const staff = user?.staff;
    return staff?.is_active === true && ["admin", "creator"].includes(staff.role);
  }

  function requiresProfileOnly(user) {
    if (isPrivileged(user)) return false;
    if (accessMode === "closed_profile") return true;
    if (accessMode === "winter_test") {
      return user?.participant?.access_role !== "winter_test";
    }
    return false;
  }

  function showLoginOnly() {
    const registerTab = document.getElementById("authRegisterTab");
    const loginTab = document.getElementById("authLoginTab");
    const registerForm = document.getElementById("authRegisterForm");
    const loginForm = document.getElementById("authLoginForm");
    if (!registerTab || !loginTab || !registerForm || !loginForm) return;

    registerTab.hidden = true;
    registerForm.hidden = true;
    loginTab.hidden = false;
    loginForm.hidden = true;
    loginTab.classList.add("active");
    registerTab.classList.remove("active");
    loginTab.setAttribute("aria-selected", "true");
    registerTab.setAttribute("aria-selected", "false");

    const opener = document.getElementById("campAuthOpen");
    if (opener) opener.setAttribute("aria-label", "Открыть личный кабинет");
  }

  function renderRestrictedHome() {
    document.querySelectorAll(
      "body > section, main > section, .camp-world, .horizon-map, #guides, #legends, #map, .site-footer, footer, .scroll-cue"
    ).forEach(node => {
      if (!node.classList.contains("hero")) node.hidden = true;
    });
    document.querySelectorAll(".menu-links, .menu-age").forEach(node => { node.hidden = true; });

    const intro = document.querySelector(".auth-intro");
    if (intro) {
      intro.textContent = accessMode === "winter_test"
        ? "Сейчас открыт только личный кабинет участникам зимнего теста."
        : "Сейчас доступен только личный кабинет участника.";
    }

    if (!currentUser) showLoginOnly();
    else {
      const accountButton = document.getElementById("menuAccount");
      if (accountButton) accountButton.hidden = false;
    }
  }

  function renderRestrictedPage() {
    document.body.replaceChildren();
    document.body.style.cssText =
      "margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#e7f1e9;color:#20302d;font-family:Inter,system-ui,sans-serif";
    const panel = document.createElement("main");
    panel.style.cssText =
      "width:min(520px,100%);padding:32px;border-radius:24px;background:#fffaf1;box-shadow:0 14px 38px #244c3b18;text-align:center";
    const title = document.createElement("h1");
    title.textContent = accessMode === "winter_test"
      ? "Доступ только для участников зимнего теста"
      : "Доступен только личный кабинет";
    title.style.cssText = "font-family:Oswald,Inter,sans-serif;font-size:30px;margin:0 0 12px";
    const message = document.createElement("p");
    message.textContent = accessMode === "winter_test"
      ? "Для этого раздела нужна роль участника зимнего теста. Войди в свой аккаунт, чтобы открыть личный кабинет."
      : "Игры, задания и остальные разделы временно закрыты. Личный кабинет остаётся доступен.";
    message.style.cssText = "line-height:1.6;color:#64736b;margin:0 0 22px";
    const link = document.createElement("a");
    link.href = new URL("./index.html", location.href).toString();
    link.textContent = "Перейти в личный кабинет";
    link.style.cssText =
      "display:inline-block;padding:13px 20px;border-radius:999px;background:#f36f3d;color:#fff;text-decoration:none;font-weight:800";
    panel.append(title, message, link);
    document.body.append(panel);
  }

  function render() {
    if (!modeLoaded || !requiresProfileOnly(currentUser)) return;
    if (isHome) renderRestrictedHome();
    else renderRestrictedPage();
  }

  async function initialize() {
    try {
      const access = await api.siteAccess();
      if (!["open_all", "winter_test", "closed_profile"].includes(access?.mode)) {
        throw new Error("Сервер вернул неизвестный режим доступа.");
      }
      accessMode = access.mode;
      modeLoaded = true;
      try {
        currentUser = userIdentity(await api.me());
      } catch {
        currentUser = null;
      }
      render();
    } catch (error) {
      // Fail open for presentation only when the access service itself is
      // unreachable; every protected write/game endpoint independently checks
      // the mode and role on the server.
      console.error("Не удалось проверить режим доступа Yandex:", error);
    }
  }

  window.addEventListener("gorizont:auth-changed", event => {
    const detail = event.detail || {};
    if ("participant" in detail || "staff" in detail) {
      currentUser = userIdentity({
        participant: detail.participant ?? null,
        staff: detail.staff ?? null,
      });
    } else if ("user" in detail) {
      currentUser = userIdentity(detail.user);
    } else {
      currentUser = null;
    }
    render();
  });

  void initialize();
})();
