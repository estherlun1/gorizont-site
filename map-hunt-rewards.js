import { isYandexPreviewSelected } from "./yandex-game-rewards-client.js";

const SUPABASE_URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_AAH7gXgeq_KRm6PdropyMg_V6op0enJ";
let supabasePromise = null;

async function getSupabase() {
  if (!supabasePromise) {
    supabasePromise = import("https://esm.sh/@supabase/supabase-js@2").then(({ createClient }) =>
      createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          storageKey: "gorizont-auth-session",
        },
      })
    );
  }
  return supabasePromise;
}

let requestStarted = false;

function showMapHuntMessage(message) {
  const copy = document.querySelector("#huntTab .hunt-copy");
  if (copy) copy.textContent = message;
}

// The Yandex reward adapter owns this event in preview mode.
// Register the legacy listener only outside preview to avoid duplicate awards.
if (!isYandexPreviewSelected()) {
  window.addEventListener("gorizont:map-hunt-completed", async (event) => {
    if (requestStarted) return;
    requestStarted = true;

    try {
      const itemIds = event.detail?.item_ids;
      if (!Array.isArray(itemIds) || itemIds.length !== 8) {
        showMapHuntMessage("Не удалось подтвердить результат. Попробуй пройти игру ещё раз.");
        requestStarted = false;
        return;
      }

      const supabase = await getSupabase();
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session) {
        showMapHuntMessage("Вы всё нашли! Войдите в аккаунт, чтобы получить 20 горизонтиков. После входа пройдите игру ещё раз.");
        requestStarted = false;
        return;
      }

      const response = await fetch(`${SUPABASE_URL}/functions/v1/complete-map-hunt`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          item_ids: itemIds,
          idempotency_key: crypto.randomUUID(),
        }),
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Не удалось отправить результат");

      if (result.awarded) {
        showMapHuntMessage("Вы всё нашли! Держите 20 горизонтиков! ⭐");
      } else if (result.status === "daily_limit" || result.daily_limit) {
        showMapHuntMessage("Вы всё нашли! Награду за эту игру сегодня вы уже получили. Возвращайтесь завтра! ⭐");
      } else if (result.duplicate_request) {
        showMapHuntMessage("Результат этой игры уже был отправлен.");
      } else {
        showMapHuntMessage("Все предметы найдены! Результат отправлен на проверку.");
      }
      window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
    } catch (error) {
      console.error("Map hunt reward error:", error);
      showMapHuntMessage(error?.message || "Предметы найдены, но не удалось отправить результат. Войди в аккаунт и попробуй позже.");
      requestStarted = false;
    }
  });
}
