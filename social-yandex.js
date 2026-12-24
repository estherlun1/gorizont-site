import { api } from "./api-client.js";
import { normalizeAchievementList } from "./achievement-catalog.js?v=20261224-catalog-v2";

(() => {
  "use strict";
  let participant = null;
  let initialized = false;
  let loading = false;
  let achievementsLoading = null;
  let friendsLoading = null;

  const $ = selector => document.querySelector(selector);
  const names = { mila: "Мила", misha: "Миша", rosa: "Роза", petya: "Петя" };
  const traits = {
    explorer: "Исследователь", creator: "Творец", energizer: "Энерджайзер",
    social: "Душа компании", guardian: "Хранитель", inventor: "Изобретатель",
    positive: "Позитивный", dreamy: "Мечтательный", sociable: "Общительный",
    calm: "Спокойный", shy: "Застенчивый", cheerful: "Весёлый",
    thoughtful: "Задумчивый", mischievous: "Озорной", determined: "Решительный",
    curious: "Любопытный",
  };

  function plural(value) {
    const n = Math.abs(Number(value) || 0) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return "горизонтиков";
    if (last > 1 && last < 5) return "горизонтика";
    if (last === 1) return "горизонтик";
    return "горизонтиков";
  }

  function setText(selector, value) {
    const node = $(selector);
    if (node) node.textContent = value;
  }

  function clearPanels(message = "") {
    for (const selector of [
      "#gorizont-friend-search-results", "#gorizont-friend-incoming",
      "#gorizont-friend-list", "#gorizont-friend-progress",
      "#gorizont-achievement-list",
    ]) {
      const node = $(selector);
      if (node) {
        node.textContent = message;
        if (selector === "#gorizont-friend-incoming" || selector === "#gorizont-friend-list") {
          delete node.dataset.loaded;
        }
      }
    }
  }

  function makeButton(label, secondary = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.style.cssText = "border:0;border-radius:10px;padding:8px 11px;background:" +
      (secondary ? "#e8eee6;color:#315846" : "#315846;color:#fff") +
      ";font-weight:700;cursor:pointer";
    return button;
  }

  function addActionRow(container, person, actions) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 0;border-bottom:1px solid #e1e8dc";
    const name = document.createElement("span");
    name.textContent = person?.nickname || person?.full_name || "Участник";
    name.style.cssText = "min-width:0;overflow-wrap:anywhere";
    const buttons = document.createElement("span");
    buttons.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end";
    for (const action of actions) {
      const button = makeButton(action.label, action.secondary);
      button.addEventListener("click", async () => {
        if (row.dataset.busy === "true") return;
        row.dataset.busy = "true";
        for (const control of buttons.querySelectorAll("button")) control.disabled = true;
        button.textContent = "Обрабатываем…";
        button.style.opacity = ".7";
        try {
          await action.run();
          row.replaceChildren();
          row.style.cssText += ";padding:8px 0;color:#47734f;font-weight:700";
          row.textContent = action.done || "Готово";
          // Refresh in the background; don't keep the successful action waiting
          // for the full friends list and its profile lookups.
          if (action.refresh) void action.refresh();
        } catch (error) {
          delete row.dataset.busy;
          for (const control of buttons.querySelectorAll("button")) control.disabled = false;
          button.textContent = action.label;
          button.style.opacity = "1";
          setText("#gorizont-nickname-status", error?.message || "Не удалось выполнить действие.");
        }
      });
      buttons.appendChild(button);
    }
    row.append(name, buttons);
    container.appendChild(row);
  }

  function renderAchievementGrid(container, achievements, compact = false) {
    container.replaceChildren();
    if (!achievements.length) {
      container.textContent = "Пока нет достижений.";
      return;
    }
    const grid = document.createElement("div");
    grid.className = "gorizont-achievement-grid";
    grid.style.cssText = "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:stretch;width:100%;min-width:0";
    let unlocked = 0;
    for (const item of achievements) {
      if (item.unlocked) unlocked++;
      const card = document.createElement("article");
      card.className = "gorizont-achievement-card";
      card.style.cssText = "display:flex;flex-direction:column;align-items:center;min-width:0;min-height:154px;overflow:hidden;padding:10px 8px;border-radius:12px;background:#fff;border:1px solid #e2e9dc;text-align:center";
      const image = document.createElement("img");
      image.src = item.icon_path || "assets/achievements/first-look.png";
      image.alt = "";
      image.loading = "lazy";
      image.style.cssText = "width:" + (compact ? "58px" : "76px") + ";height:" +
        (compact ? "58px" : "76px") + ";object-fit:contain" +
        (item.unlocked ? "" : ";filter:grayscale(1);opacity:.55");
      image.onerror = () => { image.hidden = true; };
      const title = document.createElement("strong");
      title.textContent = item.name || "Достижение";
      title.style.cssText = "display:block;max-width:100%;font-size:12px;line-height:1.25;margin:5px 0;overflow-wrap:anywhere";
      const description = document.createElement("small");
      description.textContent = item.description || "";
      description.style.cssText = "display:block;max-width:100%;font-size:10px;line-height:1.35;color:#788273;overflow-wrap:anywhere";
      const status = document.createElement("small");
      const thresholds = Array.isArray(item.thresholds) && item.thresholds.length
        ? item.thresholds : [1];
      const target = thresholds[Math.min(Number(item.level) || 0, thresholds.length - 1)] || thresholds[thresholds.length - 1];
      status.textContent = item.unlocked
        ? "Получено · уровень " + (item.level || 1)
        : "Прогресс " + (item.progress || 0) + " / " + target;
      status.style.cssText = "display:block;margin-top:6px;font-size:10px;font-weight:700;color:" +
        (item.unlocked ? "#47734f" : "#8b7656");
      card.append(image, title, description, status);
      grid.appendChild(card);
    }
    if (compact) {
      const count = document.createElement("p");
      count.textContent = "Открыто " + unlocked + " из " + achievements.length;
      count.style.cssText = "grid-column:1/-1;margin:0 0 2px;color:#71816c;font-size:12px";
      grid.prepend(count);
    }
    container.appendChild(grid);
  }

  function renderFriendProfile(out, data) {
    out.replaceChildren();
    const person = data.person || {};
    const config = person.avatar_config || {};
    const personality = config.personality || {};
    const card = document.createElement("section");
    card.className = "gorizont-friend-profile";
    card.style.cssText = "margin:18px 0 6px;padding:16px;border:1px solid #d7dfd2;border-radius:18px;background:linear-gradient(145deg,#fffdf5,#f2f6e9);box-shadow:0 5px 18px #304b3514";
    const top = document.createElement("div");
    top.style.cssText = "display:flex;align-items:center;gap:13px;flex-wrap:wrap";
    const avatar = document.createElement("div");
    avatar.style.cssText = "width:88px;height:88px;flex:0 0 88px;border-radius:22px;overflow:hidden;background:#e8efd9;display:grid;place-items:center;font-size:42px;border:2px solid #d3dfc7";
    if (person.avatar_url) {
      const image = document.createElement("img");
      image.src = person.avatar_url;
      image.alt = "Аватар " + (person.nickname || "друга");
      image.style.cssText = "width:100%;height:100%;object-fit:cover";
      image.onerror = () => { avatar.textContent = "🌲"; };
      avatar.appendChild(image);
    } else avatar.textContent = "🌲";

    const identity = document.createElement("div");
    identity.style.cssText = "flex:1;min-width:160px";
    const kicker = document.createElement("small");
    kicker.textContent = "ПРОФИЛЬ ДРУГА";
    kicker.style.cssText = "display:block;font-size:10px;letter-spacing:.12em;color:#71816c;font-weight:800;margin-bottom:4px";
    const title = document.createElement("h4");
    title.textContent = person.nickname || person.full_name || "Участник Горизонта";
    title.style.cssText = "font-size:21px;margin:0 0 5px;color:#294b38";
    const character = document.createElement("p");
    character.textContent = "Герой: " + (names[config.character] || "ещё не выбран");
    character.style.cssText = "margin:0;color:#65735f;font-size:12px";
    identity.append(kicker, title, character);
    top.append(avatar, identity);

    const close = makeButton("Скрыть профиль", true);
    close.addEventListener("click", () => out.replaceChildren());
    top.appendChild(close);
    card.appendChild(top);

    const hero = document.createElement("div");
    hero.style.cssText = "margin-top:12px;padding:12px;border-radius:13px;background:#e9efd9;color:#405a31";
    const mainTrait = document.createElement("strong");
    mainTrait.style.cssText = "display:block;font-size:14px";
    mainTrait.textContent = traits[personality.primary] || "Характер ещё не выбран";
    const secondaryTrait = document.createElement("span");
    secondaryTrait.style.cssText = "display:block;font-size:12px;margin-top:4px";
    secondaryTrait.textContent = personality.secondary
      ? "Дополнительная черта: " + (traits[personality.secondary] || "не указана")
      : "Дополнительная черта пока не выбрана";
    hero.append(mainTrait, secondaryTrait);
    card.appendChild(hero);

    const balance = document.createElement("div");
    balance.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding:13px 14px;border-radius:13px;background:#315846;color:#fff";
    const balanceTitle = document.createElement("strong");
    balanceTitle.textContent = "Баланс горизонтиков";
    const balanceValue = document.createElement("strong");
    balanceValue.style.cssText = "font-size:20px;white-space:nowrap";
    const total = Number(data.balance || 0);
    balanceValue.textContent = total + " " + plural(total) + " ⭐";
    balance.append(balanceTitle, balanceValue);
    card.appendChild(balance);

    const heading = document.createElement("h5");
    heading.textContent = "Достижения";
    heading.style.cssText = "margin:16px 0 9px;color:#315846;font-size:16px";
    card.appendChild(heading);
    renderAchievementGrid(card, normalizeAchievementList(data.achievements || []), true);
    out.appendChild(card);
  }

  async function loadFriends({ force = false } = {}) {
    const incoming = $("#gorizont-friend-incoming");
    const list = $("#gorizont-friend-list");
    if (!incoming || !list || !participant) return;
    if (friendsLoading) return friendsLoading;
    if (!force && incoming.dataset.loaded === "true" && list.dataset.loaded === "true") return;

    const request = (async () => {
      incoming.textContent = "Загружаем заявки…";
      list.textContent = "Загружаем друзей…";

      // Load requests and accepted friends independently. A slow or failed
      // friends lookup must never hide incoming requests from the user.
      const [requestsResult, friendsResult] = await Promise.allSettled([
        api.incomingFriendRequests(),
        api.friends(),
      ]);

      if (requestsResult.status === "fulfilled") {
        const requestItems = Array.isArray(requestsResult.value?.results)
          ? requestsResult.value.results : [];
        incoming.replaceChildren();
        if (!requestItems.length) incoming.textContent = "Новых заявок пока нет.";
        for (const item of requestItems) {
          addActionRow(incoming, item.person, [
            {
              label: "Принять", done: "Принято",
              run: () => api.respondFriendRequest(item.id, true),
              refresh: () => loadFriends({ force: true }),
            },
            {
              label: "Отклонить", secondary: true, done: "Отклонено",
              run: () => api.respondFriendRequest(item.id, false),
              refresh: () => loadFriends({ force: true }),
            },
          ]);
        }
        incoming.dataset.loaded = "true";
      } else {
        incoming.replaceChildren();
        incoming.textContent = "Не удалось загрузить заявки. ";
        const retry = makeButton("Повторить");
        retry.addEventListener("click", () => {
          delete incoming.dataset.loaded;
          void loadFriends({ force: true });
        });
        incoming.appendChild(retry);
        console.warn("Yandex incoming friend requests failed:", requestsResult.reason);
      }

      if (friendsResult.status === "fulfilled") {
        const friendItems = Array.isArray(friendsResult.value?.results)
          ? friendsResult.value.results : [];
        list.replaceChildren();
        if (!friendItems.length) list.textContent = "Пока нет друзей. Найди знакомых по игровому нику!";
        for (const person of friendItems) {
          const row = document.createElement("div");
          row.style.cssText = "display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid #e1e8dc";
          const avatar = document.createElement("span");
          avatar.style.cssText = "width:42px;height:42px;flex:0 0 42px;border-radius:50%;overflow:hidden;background:#e9efd9;display:grid;place-items:center;font-size:22px";
          if (person.avatar_url) {
            const image = document.createElement("img");
            image.src = person.avatar_url;
            image.alt = "";
            image.style.cssText = "width:100%;height:100%;object-fit:cover";
            image.onerror = () => { avatar.textContent = "🌲"; };
            avatar.appendChild(image);
          } else avatar.textContent = "🌲";
          const name = document.createElement("strong");
          name.textContent = person.nickname || person.full_name || "Участник";
          name.style.cssText = "flex:1;min-width:0;font-size:14px";
          const profile = makeButton("Профиль");
          profile.addEventListener("click", async () => {
            const out = $("#gorizont-friend-progress");
            if (!out) return;
            out.textContent = "Загружаем профиль…";
            try {
              const data = await api.friendProgress(person.id);
              renderFriendProfile(out, data);
            } catch (error) {
              out.textContent = error?.message || "Не удалось загрузить профиль.";
            }
          });
          row.append(avatar, name, profile);
          list.appendChild(row);
        }
        list.dataset.loaded = "true";
      } else {
        list.replaceChildren();
        list.textContent = "Не удалось загрузить список друзей. Попробуй обновить его позже.";
        console.warn("Yandex friends list failed:", friendsResult.reason);
      }
    })();
    friendsLoading = request;
    try {
      return await request;
    } finally {
      if (friendsLoading === request) friendsLoading = null;
    }
  }

  async function loadAchievements() {
    const target = $("#gorizont-achievement-list");
    if (!target || !participant) return;
    if (achievementsLoading) return achievementsLoading;
    const hasPreviousGrid = Boolean(target.querySelector(".gorizont-achievement-grid"));
    if (!hasPreviousGrid) target.textContent = "Загружаем достижения…";

    const request = (async () => {
      try {
        const data = await api.myAchievements();
        renderAchievementGrid(target, normalizeAchievementList(data.achievements || []), true);
      } catch (error) {
        if (!hasPreviousGrid) {
          target.textContent = "Не удалось загрузить достижения. " + (error?.message || "Попробуй позже.");
        }
        console.warn("Yandex achievements refresh failed:", error);
      }
    })();
    achievementsLoading = request;
    try {
      return await request;
    } finally {
      if (achievementsLoading === request) achievementsLoading = null;
    }
  }

  function bindPanels() {
    if (initialized) return;
    initialized = true;
    document.addEventListener("click", event => {
      if (event.target.closest('[data-profile-tab="friends"]')) {
        void loadFriends({ force: true });
      }
    });
    $("#gorizont-friend-search")?.addEventListener("submit", async event => {
      event.preventDefault();
      const query = $("#gorizont-friend-query")?.value.trim() || "";
      const out = $("#gorizont-friend-search-results");
      if (!out) return;
      if (query.length < 2) { out.textContent = "Введи хотя бы 2 символа."; return; }
      out.textContent = "Ищем…";
      try {
        const data = await api.searchFriends(query);
        out.replaceChildren();
        const results = data.results || [];
        if (!results.length) { out.textContent = "Никого не нашли. Проверь написание ника."; return; }
        for (const person of results) {
          addActionRow(out, person, [{
            label: "Добавить", done: "Заявка отправлена",
            run: () => api.sendFriendRequest(person.id),
            refresh: () => loadFriends({ force: true }),
          }]);
        }
      } catch (error) {
        out.textContent = error?.message || "Не удалось найти участников.";
      }
    });

    const nicknameForm = $("#gorizont-nickname-form");
    nicknameForm?.addEventListener("submit", async event => {
      event.preventDefault();
      const input = $("#gorizont-nickname-input");
      const status = $("#gorizont-nickname-status");
      const button = nicknameForm.querySelector("button");
      if (!input || !status || !button) return;
      button.disabled = true;
      status.textContent = "Проверяем ник…";
      try {
        const result = await api.updateNickname(input.value);
        participant = { ...participant, nickname: result.nickname };
        try { localStorage.setItem("gorizont-participant", JSON.stringify(participant)); } catch {}
        input.value = result.nickname;
        status.textContent = "Ник успешно изменён.";
        window.dispatchEvent(new CustomEvent("gorizont:participant-updated", {
          detail: { participant },
        }));
      } catch (error) {
        status.textContent = error?.message || "Не удалось изменить ник.";
      } finally {
        button.disabled = false;
      }
    });
  }

  async function syncSession() {
    if (loading) return;
    loading = true;
    try {
      const session = await api.me();
      const next = session?.participant || null;
      if (!next?.id) {
        participant = null;
        clearPanels("");
        const input = $("#gorizont-nickname-input");
        if (input) input.value = "";
        return;
      }
      participant = next;
      bindPanels();
      const input = $("#gorizont-nickname-input");
      if (input && document.activeElement !== input) input.value = participant.nickname || "";
      await loadAchievements();
    } catch (error) {
      if (error?.status === 401) {
        participant = null;
        clearPanels("");
        const input = $("#gorizont-nickname-input");
        if (input) input.value = "";
      } else {
        // Keep the last good profile and achievement grid during transient API failures.
        console.warn("Yandex social session check failed; retaining cached profile:", error);
        const target = $("#gorizont-achievement-list");
        if (target && !target.querySelector(".gorizont-achievement-grid")) {
          target.textContent = "Временно не удалось обновить достижения. Повтори позже.";
        }
      }
    } finally {
      loading = false;
    }
  }

  window.GorizontYandexSocial = {
    refresh: syncSession,
    trackAchievement: (event, eventKey) => api.recordAchievementEvent(event, eventKey),
  };

  window.addEventListener("gorizont:auth-changed", event => {
    if (event.detail?.participant || event.detail?.user) void syncSession();
    else {
      participant = null;
      clearPanels("");
    }
  });
  window.addEventListener("gorizont:points-updated", () => {
    if (participant) void loadAchievements();
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void syncSession(), { once: true });
  } else {
    void syncSession();
  }
})();
