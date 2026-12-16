import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: "gorizont-auth-session",
  },
});

const form = document.getElementById("walletForm");
const numberInput = document.getElementById("walletNumber");
const codeInput = document.getElementById("recoveryCode");
const button = document.getElementById("connectButton");
const message = document.getElementById("message");

function setMessage(value, error = false) {
  message.textContent = value;
  message.style.color = error ? "#a33d2b" : "#47734f";
}

function normalizeCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z2-9]/g, "");
}

async function connectWallet(username, recoveryCode) {
  const cleanUsername = String(username || "").trim().toLowerCase();
  const cleanCode = normalizeCode(recoveryCode);

  if (!/^wallet_[a-hj-np-z2-9]{10}$/.test(cleanUsername) || cleanCode.length !== 24) {
    throw new Error("Проверь номер карточки и код восстановления.");
  }

  const response = await fetch(SUPABASE_URL + "/functions/v1/login-user", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_PUBLISHABLE_KEY,
    },
    body: JSON.stringify({ username: cleanUsername, password: cleanCode }),
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error) {
    throw new Error(result.error || "Не удалось открыть карточку. Проверь код и попробуй ещё раз.");
  }
  if (!result.session?.access_token || !result.session?.refresh_token || !result.participant?.id) {
    throw new Error("Сервер не вернул данные игровой карточки.");
  }

  const { error: sessionError } = await supabase.auth.setSession({
    access_token: result.session.access_token,
    refresh_token: result.session.refresh_token,
  });
  if (sessionError) throw new Error("Не удалось сохранить вход. Попробуй отсканировать карточку ещё раз.");

  const { data: profile, error: profileError } = await supabase
    .from("participants")
    .select("id, full_name, nickname, username, avatar_url, avatar_config")
    .eq("id", result.participant.id)
    .maybeSingle();

  if (profileError || !profile) {
    await supabase.auth.signOut();
    throw new Error("Игровой профиль не найден. Обратись к сотруднику лагеря.");
  }

  localStorage.setItem("gorizont-participant", JSON.stringify(profile));
  window.location.replace("./index.html");
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "Открываем карточку…";
  setMessage("Проверяем карточку…");
  try {
    await connectWallet(numberInput.value, codeInput.value);
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Не удалось выполнить вход.", true);
  } finally {
    button.disabled = false;
    button.textContent = "Открыть мой профиль →";
  }
});

// A QR card stores its credential only in the URL fragment. Fragments are not sent
// to the web server; remove it from browser history immediately after reading it.
(async () => {
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const encoded = hashParams.get("key");
  if (!encoded) return;

  history.replaceState(null, "", window.location.pathname + window.location.search);
  button.disabled = true;
  button.textContent = "Открываем карточку…";
  setMessage("QR-код распознан. Проверяем карточку…");

  try {
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));

    if (payload?.v !== 1 || typeof payload?.u !== "string" || typeof payload?.p !== "string") {
      throw new Error("Этот QR-код не похож на карточку Горизонта.");
    }

    await connectWallet(payload.u, payload.p);
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Не удалось прочитать QR-код.", true);
    button.disabled = false;
    button.textContent = "Открыть мой профиль →";
  }
})();
