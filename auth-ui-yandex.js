import { api } from "./api-client.js?v=20261224-reset-links-v1";
import { normalizeAchievementList } from "./achievement-catalog.js";

(() => {
  const modal = document.getElementById("campAuthModal");
  if (!modal) return;

  const $ = id => document.getElementById(id);
  const registerForm = $("authRegisterForm");
  const loginForm = $("authLoginForm");
  const profile = $("authProfile");
  const tabs = modal.querySelector(".auth-tabs");
  const title = $("authTitle");
  const intro = modal.querySelector(".auth-intro");
  const status = $("authStatus");
  const openers = [
    $("campAuthOpen"),
    ...document.querySelectorAll("[data-open-auth]"),
  ].filter(Boolean);

  let busy = false;
  let currentUser = null;
  let resetForm = null;
  let passwordChangeForm = null;
  let nicknameFormBound = false;
  let previousFocus = null;
  let savedOverflow = "";

  function persistParticipantCache(participant) {
    try { globalThis.localStorage?.setItem("gorizont-participant", JSON.stringify(participant)); }
    catch { /* The Yandex session is server-backed; this cache is optional. */ }
  }

  function clearParticipantCache() {
    try { globalThis.localStorage?.removeItem("gorizont-participant"); }
    catch { /* The Yandex session is server-backed; this cache is optional. */ }
  }

  function setStatus(message, isError = false) {
    if (!status) return;
    status.textContent = message || "";
    status.style.color = isError ? "#a33d2b" : "#47734f";
  }

  function setBusy(value) {
    busy = value;
    for (const form of [registerForm, loginForm, resetForm, passwordChangeForm]) {
      const button = form?.querySelector('button[type="submit"]');
      if (button) button.disabled = value;
    }
  }

  function open() {
    previousFocus = document.activeElement;
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    if (currentUser) {
      profile.hidden = false;
      $("authProfileName")?.focus?.();
    } else {
      registerForm?.querySelector("input[name='full_name']")?.focus();
    }
  }

  function close() {
    if (busy) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    document.body.style.overflow = savedOverflow;
    if (previousFocus?.isConnected) {
      try { previousFocus.focus({ preventScroll: true }); }
      catch { previousFocus.focus(); }
    }
  }

  function clearTransientForms() {
    resetForm?.remove();
    passwordChangeForm?.remove();
    resetForm = null;
    passwordChangeForm = null;
  }

  function renderAccountChrome(user) {
    const participant = user?.participant ?? null;
    const staff = user?.staff ?? null;
    const signedIn = Boolean(participant || staff);
    const label = participant?.nickname || participant?.username ||
      staff?.display_name || staff?.role || "друг";
    const mainOpener = $("campAuthOpen");
    if (mainOpener) {
      const arrow = mainOpener.querySelector(".arrow");
      mainOpener.classList.toggle("is-authenticated", signedIn);
      if (mainOpener.firstChild) {
        mainOpener.firstChild.textContent = signedIn
          ? "Мой профиль · " + label
          : "создать аккаунт / войти ";
      }
      if (arrow) arrow.textContent = signedIn ? " ↗" : "→";
    }
    const menuAccount = $("menuAccount");
    if (menuAccount) {
      menuAccount.hidden = !signedIn;
      const greeting = $("menuAccountGreeting");
      if (greeting) {
        const name = participant?.full_name || participant?.nickname ||
          staff?.display_name || "друг";
        greeting.textContent = "Привет, " + name.trim().split(/\\s+/)[0] + "!";
      }
    }
  }

  function showLogin() {
    renderAccountChrome(null);
    clearTransientForms();
    if (tabs) tabs.hidden = false;
    registerForm.hidden = true;
    loginForm.hidden = false;
    $("authRegisterTab")?.classList.remove("active");
    $("authLoginTab")?.classList.add("active");
    $("authRegisterTab")?.setAttribute("aria-selected", "false");
    $("authLoginTab")?.setAttribute("aria-selected", "true");
    if (title) title.textContent = "Вход в Горизонт";
    if (intro) intro.textContent = "Рады снова видеть тебя!";
    setStatus("");
    loginForm.querySelector('input[name="username"]')?.focus();
  }

  function showRegister() {
    renderAccountChrome(null);
    clearTransientForms();
    if (tabs) tabs.hidden = false;
    registerForm.hidden = false;
    loginForm.hidden = true;
    $("authRegisterTab")?.classList.add("active");
    $("authLoginTab")?.classList.remove("active");
    $("authRegisterTab")?.setAttribute("aria-selected", "true");
    $("authLoginTab")?.setAttribute("aria-selected", "false");
    if (title) title.textContent = "Создать аккаунт";
    if (intro) intro.textContent = "Собирай горизонтики за игры и участвуй в жизни лагеря.";
    setStatus("");
  }

  function setProfileTab(name) {
    const allowed = ["achievements", "friends", "balance"];
    const active = allowed.includes(name) ? name : "balance";
    profile?.querySelectorAll("[data-profile-tab]").forEach(button => {
      const selected = button.dataset.profileTab === active;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", String(selected));
    });
    profile?.querySelectorAll("[data-profile-panel]").forEach(panel => {
      panel.hidden = panel.dataset.profilePanel !== active;
    });
  }

  profile?.addEventListener("click", event => {
    const button = event.target.closest("[data-profile-tab]");
    if (button) setProfileTab(button.dataset.profileTab);
  });

  async function loadOwnWallet() {
    if (!currentUser?.participant) return;
    const balanceNode = profile.querySelector(".auth-points-preview small");
    const historyNode = $("authPointsHistory");
    if (balanceNode) balanceNode.textContent = "Загружаем баланс…";
    if (historyNode) historyNode.textContent = "Загружаем историю…";
    try {
      const data = await api.myTransactions();
      const balance = Number(data.balance || 0);
      if (balanceNode) balanceNode.textContent = balance + " горизонтиков";
      if (!historyNode) return;
      historyNode.replaceChildren();
      const items = Array.isArray(data.transactions) ? data.transactions : [];
      if (!items.length) {
        const empty = document.createElement("p");
        empty.className = "auth-history-empty";
        empty.textContent = "Пока нет операций. Первые горизонтики можно заработать в играх!";
        historyNode.append(empty);
        return;
      }
      const gameNames = {
        backpack: "Собери рюкзак",
        find_difference: "Найди отличия",
        find_difference_1: "Найди отличия · уровень 1",
        find_difference_2: "Найди отличия · уровень 2",
        find_difference_3: "Найди отличия · уровень 3",
        find_difference_4: "Найди отличия · уровень 4",
        memory: "Запомни картинку",
        map_hunt: "Карта сокровищ",
        maze: "Лабиринт",
        character_builder: "Собери персонажа",
        stereograms: "Стереокартинки",
        "find-differences": "Найди отличия",
        "find-difference": "Найди отличия",
        find_difference: "Найди отличия",
        "map-hunt": "Карта сокровищ",
        "memory-game": "Запомни картинку",
        "maze-game": "Лабиринт",
        "character-builder": "Собери персонажа",
        "stereogram": "Стереокартинки",
      };
      function readableTransactionDescription(description) {
        const raw = String(description || "Операция");
        const match = raw.match(/^Награда за игру:\\s*([a-z0-9_]+)$/i);
        if (match) return "Награда за игру: " + (gameNames[match[1]] || match[1]);
        return raw;
      }
      for (const item of items.slice(0, 30)) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid #e6e9df;font-size:13px";
        const label = document.createElement("span");
        label.textContent = readableTransactionDescription(item.description) +
          (item.created_at ? " · " + new Date(item.created_at).toLocaleDateString("ru-RU") : "");
        const amount = document.createElement("strong");
        const value = Number(item.amount || 0);
        amount.textContent = (value > 0 ? "+" : "") + value;
        amount.style.color = value < 0 ? "#a64b36" : "#47734f";
        row.append(label, amount);
        historyNode.append(row);
      }
    } catch (error) {
      if (balanceNode) balanceNode.textContent = "Не удалось загрузить баланс.";
      if (historyNode) historyNode.textContent = error.message || "Не удалось загрузить историю операций.";
    }
  }


  let achievementLoadVersion = 0;

  async function loadOwnAchievements() {
    const target = $("gorizont-achievement-list");
    if (!target || !currentUser?.participant) return;
    const version = ++achievementLoadVersion;
    target.textContent = "Загружаем достижения…";
    try {
      const data = await api.myAchievements();
      if (version !== achievementLoadVersion || !currentUser?.participant) return;
      const achievements = normalizeAchievementList(data.achievements || []);
      target.replaceChildren();
      const summary = document.createElement("p");
      const unlockedCount = achievements.filter(item => item.unlocked).length;
      summary.textContent = "Открыто " + unlockedCount + " из " + achievements.length;
      summary.style.cssText = "margin:0 0 12px;color:#71816c;font-size:12px";
      target.append(summary);
      const grid = document.createElement("div");
      grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:9px";
      for (const item of achievements) {
        const card = document.createElement("article");
        card.style.cssText = "min-width:0;padding:11px 9px;border-radius:13px;background:#fff;border:1px solid #e2e9dc;text-align:center";
        const image = document.createElement("img");
        image.src = item.icon_path || "assets/achievements/first-look.png";
        image.alt = "";
        image.loading = "lazy";
        image.style.cssText = "width:68px;height:68px;object-fit:contain" +
          (item.unlocked ? "" : ";filter:grayscale(1);opacity:.5");
        const name = document.createElement("strong");
        name.textContent = item.name || "Достижение";
        name.style.cssText = "display:block;margin:5px 0;font-size:12px;color:#3c5140";
        const description = document.createElement("small");
        description.textContent = item.description || "";
        description.style.cssText = "display:block;font-size:10px;line-height:1.35;color:#788273";
        const status = document.createElement("small");
        const thresholds = Array.isArray(item.thresholds) && item.thresholds.length ? item.thresholds : [1];
        const progress = Number(item.progress || 0);
        const level = Number(item.level || 0);
        status.textContent = item.unlocked
          ? "Получено · уровень " + Math.max(1, level)
          : "Прогресс " + progress + " / " + thresholds[Math.min(level, thresholds.length - 1)];
        status.style.cssText = "display:block;margin-top:7px;font-size:10px;font-weight:700;color:" +
          (item.unlocked ? "#47734f" : "#8b7656");
        card.append(image, name, description, status);
        grid.append(card);
      }
      target.append(grid);
    } catch (error) {
      if (version !== achievementLoadVersion) return;
      target.textContent = error.message || "Не удалось загрузить достижения.";
    }
  }

  window.addEventListener("gorizont:achievement-unlocked", () => {
    if (currentUser?.participant) void loadOwnAchievements();
  });
  window.addEventListener("gorizont:achievements-updated", () => {
    if (currentUser?.participant) void loadOwnAchievements();
  });
  window.addEventListener("gorizont:points-updated", () => {
    void loadOwnWallet();
    if (currentUser?.participant) void loadOwnAchievements();
  });

  function bindNicknameEditor(participant) {
    const details = $("profileNicknameDetails");
    const form = $("gorizont-nickname-form");
    const input = $("gorizont-nickname-input");
    const statusNode = $("gorizont-nickname-status");
    if (details) details.hidden = !participant;
    if (!form || !input || !statusNode || nicknameFormBound) return;
    nicknameFormBound = true;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !currentUser?.participant) return;
      const nickname = input.value.trim();
      if (nickname.length < 2 || nickname.length > 30) {
        statusNode.textContent = "Ник должен содержать от 2 до 30 символов.";
        return;
      }
      const button = form.querySelector('button[type="submit"], button');
      if (button) button.disabled = true;
      statusNode.textContent = "Проверяем ник…";
      try {
        const result = await api.updateNickname(nickname);
        currentUser = {
          ...currentUser,
          participant: { ...currentUser.participant, nickname: result.nickname },
        };
        input.value = result.nickname;
        $("authProfileNick").textContent = "@" + result.nickname;
        persistParticipantCache(currentUser.participant);
        renderAccountChrome(currentUser);
        statusNode.textContent = "Игровой ник успешно изменён.";
        window.dispatchEvent(new CustomEvent("gorizont:participant-updated", {
          detail: { participant: currentUser.participant, backend: "yandex" },
        }));
      } catch (error) {
        statusNode.textContent = error.message || "Не удалось изменить ник.";
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  function showProfile(user) {
    currentUser = user || null;
    renderAccountChrome(currentUser);
    const participant = currentUser?.participant ?? null;
    const staff = currentUser?.staff ?? null;
    const display = participant?.full_name || staff?.display_name || "Привет!";
    profile.hidden = false;
    setProfileTab("balance");
    registerForm.hidden = true;
    loginForm.hidden = true;
    if (tabs) tabs.hidden = true;
    if (title) title.textContent = "Твой профиль";
    if (intro) intro.textContent = "Аккаунт работает через Yandex Cloud.";
    $("authProfileName").textContent = display;
    $("authProfileNick").textContent = participant?.nickname
      ? "@" + participant.nickname
      : staff?.role || participant?.username || "";
    bindNicknameEditor(participant);
    const hero = $("authHeroCard");
    if (hero) hero.hidden = true;

    const avatar = $("authProfileAvatar");
    if (avatar) {
      avatar.replaceChildren();
      if (participant?.avatar_url) {
        const image = document.createElement("img");
        image.src = participant.avatar_url;
        image.alt = "Аватар профиля";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.style.cssText = "width:100%;height:100%;object-fit:cover;border-radius:50%";
        avatar.append(image);
      } else {
        avatar.textContent = "🌲";
      }
    }

    void loadOwnWallet();
    void loadOwnAchievements();
    ensurePasswordChangePanel();
    profile.querySelector(".auth-avatar-edit")?.setAttribute("hidden", "");
    persistParticipantCache(participant || staff);
    window.dispatchEvent(new CustomEvent("gorizont:auth-changed", {
      detail: { participant: participant || null, staff: staff || null, backend: "yandex" },
    }));
  }

  function ensurePasswordChangePanel() {
    const balancePanel = profile.querySelector('[data-profile-panel="balance"]');
    if (!balancePanel || $("yandexPasswordChange")) return;

    const details = document.createElement("details");
    details.id = "yandexPasswordChange";
    details.style.cssText = "margin-top:16px;padding:13px;border:1px solid #e4c99f;border-radius:13px;background:#fffaf0";
    const summary = document.createElement("summary");
    summary.textContent = "Изменить пароль";
    summary.style.cssText = "font-weight:800;cursor:pointer;color:#315846";
    const form = document.createElement("form");
    form.className = "auth-form";
    form.style.cssText = "margin-top:12px;max-width:none";
    const fields = [
      ["current_password", "Текущий пароль", "current-password"],
      ["new_password", "Новый пароль", "new-password"],
      ["confirm_password", "Повтори новый пароль", "new-password"],
    ];
    for (const [name, label, autocomplete] of fields) {
      const field = document.createElement("label");
      field.textContent = label;
      const input = document.createElement("input");
      input.type = "password";
      input.name = name;
      input.autocomplete = autocomplete;
      input.required = true;
      input.maxLength = 72;
      if (name !== "current_password") input.minLength = 10;
      input.style.cssText = "display:block;width:100%;margin-top:5px;padding:11px;border:1px solid #d8e0d7;border-radius:10px";
      field.append(input);
      form.append(field);
    }
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "auth-submit";
    submit.textContent = "Сохранить новый пароль";
    const hint = document.createElement("p");
    hint.className = "auth-legal";
    hint.textContent = "Новый пароль должен содержать от 10 до 72 символов. После смены нужно войти заново.";
    const formStatus = document.createElement("p");
    formStatus.setAttribute("role", "status");
    formStatus.style.cssText = "min-height:18px;font-size:13px;color:#a33d2b";
    form.append(hint, submit, formStatus);
    details.append(summary, form);
    balancePanel.append(details);

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !form.reportValidity()) return;
      const values = new FormData(form);
      const current = String(values.get("current_password") || "");
      const next = String(values.get("new_password") || "");
      const confirm = String(values.get("confirm_password") || "");
      if (next.length < 10 || next.length > 72) {
        formStatus.textContent = "Новый пароль должен содержать от 10 до 72 символов.";
        return;
      }
      if (next !== confirm) {
        formStatus.textContent = "Новые пароли не совпадают.";
        return;
      }
      if (current === next) {
        formStatus.textContent = "Новый пароль должен отличаться от текущего.";
        return;
      }

      setBusy(true);
      formStatus.textContent = "Меняем пароль…";
      try {
        await api.changePassword({ current_password: current, new_password: next });
        api.clearLocalAuthState();
        currentUser = null;
        clearParticipantCache();
        profile.hidden = true;
        showLogin();
        setStatus("Пароль изменён. Войди с новым паролем.");
      } catch (error) {
        formStatus.textContent = error.message || "Не удалось изменить пароль.";
      } finally {
        setBusy(false);
      }
    });
  }

  function showTemporaryPasswordChange(username, temporaryPassword) {
    clearTransientForms();
    passwordChangeForm = document.createElement("form");
    passwordChangeForm.className = "auth-form";
    passwordChangeForm.innerHTML = `
      <p class="auth-legal" style="margin:0 0 12px">Это временный пароль. Придумай новый пароль, чтобы продолжить.</p>
      <label>Новый пароль<input name="new_password" type="password" minlength="10" maxlength="72" autocomplete="new-password" required></label>
      <label>Повтори новый пароль<input name="confirm_password" type="password" minlength="10" maxlength="72" autocomplete="new-password" required></label>
      <button class="auth-submit" type="submit">Сохранить новый пароль <span>→</span></button>
    `;
    loginForm.parentElement.insertBefore(passwordChangeForm, loginForm);
    registerForm.hidden = true;
    loginForm.hidden = true;
    if (tabs) tabs.hidden = true;
    if (title) title.textContent = "Придумай новый пароль";
    if (intro) intro.textContent = "После смены пароля войди в аккаунт ещё раз.";
    passwordChangeForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !passwordChangeForm.reportValidity()) return;
      const data = new FormData(passwordChangeForm);
      const next = String(data.get("new_password") || "");
      const confirm = String(data.get("confirm_password") || "");
      if (next.length < 10 || next.length > 72) {
        setStatus("Новый пароль должен содержать от 10 до 72 символов.", true);
        return;
      }
      if (next !== confirm) {
        setStatus("Пароли не совпадают.", true);
        return;
      }
      setBusy(true);
      setStatus("Меняем пароль…");
      try {
        await api.changeTemporaryPassword({
          username, temporary_password: temporaryPassword, new_password: next,
        });
        showLogin();
        setStatus("Пароль изменён. Теперь войди с новым паролем.");
        loginForm.querySelector('input[name="username"]').value = username;
      } catch (error) {
        setStatus(error.message || "Не удалось изменить пароль.", true);
      } finally {
        setBusy(false);
      }
    });
    passwordChangeForm.querySelector('input[name="new_password"]').focus();
    setStatus("Нужно задать новый пароль перед входом.");
  }

  function showPasswordResetForm() {
    clearTransientForms();
    resetForm = document.createElement("form");
    resetForm.className = "auth-form";
    resetForm.noValidate = false;
    const message = document.createElement("p");
    message.className = "auth-legal";
    message.textContent = "Заполни данные аккаунта. Запрос сразу появится в административной панели лагеря. Администратор проверит данные и подготовит восстановление доступа.";
    resetForm.append(message);

    const fields = [
      ["username", "Логин аккаунта", "text", "username", 3, 24],
      ["full_name", "Имя и фамилия", "text", "name", 2, 100],
      ["nickname", "Игровой ник", "text", "nickname", 2, 30],
    ];
    for (const [name, label, type, autocomplete, min, max] of fields) {
      const field = document.createElement("label");
      field.textContent = label;
      const input = document.createElement("input");
      input.name = name;
      input.type = type;
      input.autocomplete = autocomplete;
      input.required = true;
      input.minLength = min;
      input.maxLength = max;
      input.style.cssText = "display:block;width:100%;margin-top:5px;padding:11px;border:1px solid #d8e0d7;border-radius:10px";
      field.append(input);
      resetForm.append(field);
    }

    const formStatus = document.createElement("p");
    formStatus.className = "auth-legal";
    formStatus.setAttribute("role", "status");
    formStatus.setAttribute("aria-live", "polite");
    formStatus.style.minHeight = "20px";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "auth-submit";
    submit.textContent = "Отправить запрос";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "auth-submit";
    back.style.cssText = "margin-top:8px;background:#e8eee7;color:#315846";
    back.textContent = "Вернуться ко входу";
    back.addEventListener("click", showLogin);
    resetForm.append(submit, formStatus, back);
    resetForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !resetForm.reportValidity()) return;
      const values = new FormData(resetForm);
      const details = {
        username: String(values.get("username") || "").trim(),
        full_name: String(values.get("full_name") || "").trim(),
        nickname: String(values.get("nickname") || "").trim(),
      };
      submit.disabled = true;
      formStatus.textContent = "Отправляем запрос…";
      try {
        const result = await api.requestPasswordReset(details);
        formStatus.textContent = result.message || "Запрос передан администрации лагеря.";
        resetForm.querySelectorAll("input").forEach(input => { input.disabled = true; });
        submit.hidden = true;
      } catch (error) {
        formStatus.textContent = error.message || "Не удалось отправить запрос. Попробуй ещё раз.";
        formStatus.style.color = "#a33d2b";
        submit.disabled = false;
      }
    });
    loginForm.parentElement.insertBefore(resetForm, loginForm);
    registerForm.hidden = true;
    loginForm.hidden = true;
    if (tabs) tabs.hidden = true;
    if (title) title.textContent = "Восстановление пароля";
    if (intro) intro.textContent = "Отправь запрос прямо в администрацию лагеря.";
    resetForm.querySelector('input[name="username"]')?.focus();
  }

  for (const opener of openers) opener.addEventListener("click", open);
  $("campAuthClose")?.addEventListener("click", close);
  modal.addEventListener("click", event => {
    if (event.target === modal) close();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && modal.classList.contains("open")) close();
  });

  $("authRegisterTab")?.addEventListener("click", showRegister);
  $("authLoginTab")?.addEventListener("click", showLogin);
  $("authForgotPassword")?.addEventListener("click", showPasswordResetForm);
  $("authLogout")?.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.logout();
    } catch (error) {
      setStatus(error.message || "Не удалось выйти.", true);
    } finally {
      api.clearLocalAuthState();
      currentUser = null;
      localStorage.removeItem("gorizont-participant");
      profile.hidden = true;
      showLogin();
      setStatus("Ты вышел из аккаунта.");
      setBusy(false);
      window.dispatchEvent(new CustomEvent("gorizont:auth-changed", {
        detail: { participant: null, staff: null, backend: "yandex" },
      }));
    }
  });

  registerForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !registerForm.reportValidity()) return;
    const data = new FormData(registerForm);
    const payload = {
      full_name: String(data.get("full_name") || "").trim(),
      nickname: String(data.get("nickname") || "").trim(),
      username: String(data.get("username") || "").trim().toLowerCase(),
      email: String(data.get("email") || "").trim().toLowerCase(),
      password: String(data.get("password") || ""),
    };
    if (payload.password.length < 10 || payload.password.length > 72) {
      setStatus("Пароль должен содержать от 10 до 72 символов.", true);
      return;
    }
    setBusy(true);
    setStatus("Создаём аккаунт в Yandex Cloud…");
    try {
      await api.register(payload);
      const loginResult = await api.login({
        username: payload.username, password: payload.password,
      });
      if (loginResult.must_change_password) {
        showTemporaryPasswordChange(payload.username, payload.password);
      } else {
        const sessionUser = await api.me();
        if (!sessionUser?.participant && !sessionUser?.staff) {
          throw new Error("Вход выполнен, но сессию не удалось восстановить. Попробуй войти ещё раз.");
        }
        showProfile(sessionUser);
        setStatus("Аккаунт создан. Добро пожаловать в Горизонт!");
        registerForm.reset();
      }
    } catch (error) {
      setStatus(error.message || "Не удалось создать аккаунт.", true);
    } finally {
      setBusy(false);
    }
  });

  loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !loginForm.reportValidity()) return;
    const data = new FormData(loginForm);
    const username = String(data.get("username") || "").trim().toLowerCase();
    const password = String(data.get("password") || "");
    setBusy(true);
    setStatus("Проверяем логин и пароль…");
    try {
      const result = await api.login({ username, password });
      if (result.must_change_password) {
        showTemporaryPasswordChange(username, password);
      } else {
        const sessionUser = await api.me();
        if (!sessionUser?.participant && !sessionUser?.staff) {
          throw new Error("Вход выполнен, но сессию не удалось восстановить. Попробуй войти ещё раз.");
        }
        showProfile(sessionUser);
        setStatus("Ты успешно вошёл в Горизонт!");
        loginForm.reset();
      }
    } catch (error) {
      setStatus(error.message || "Не удалось войти.", true);
    } finally {
      setBusy(false);
    }
  });

  async function restoreSession() {
    try {
      const user = await api.me();
      if (user?.participant || user?.staff) showProfile(user);
    } catch (error) {
      if (error?.status === 401) {
        api.clearLocalAuthState();
        return;
      }
      // Keep the saved test session on 403/429/5xx, timeouts and network
      // errors. A retry after the service recovers can restore the profile.
      setStatus(
        "Не удалось проверить сохранённую сессию из-за временной ошибки API. Данные входа сохранены; попробуй обновить страницу позже.",
        true,
      );
    }
  }

  restoreSession();
})();
