import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://estherlun1.github.io"]);
const corsHeaders = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://estherlun1.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

function respond(data: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
    },
  });
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, byte => ALPHABET[byte & 31]).join("");
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");

  if (origin && !allowedOrigins.has(origin)) {
    return respond({ error: "Origin is not allowed" }, 403, origin);
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(origin) });
  }

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed" }, 405, origin);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    const serviceKey = secretKeys.default;

    if (!supabaseUrl || !serviceKey) {
      return respond({ error: "Server configuration error" }, 500, origin);
    }

    const authorization = req.headers.get("Authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) {
      return respond({ error: "Требуется вход администратора" }, 401, origin);
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: authData, error: authError } = await admin.auth.getUser(authorization.slice(7));
    if (authError || !authData.user) {
      return respond({ error: "Сессия недействительна" }, 401, origin);
    }

    const { data: staff, error: staffError } = await admin
      .from("staff_profiles")
      .select("role, is_active")
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (staffError || !staff?.is_active || !["admin", "creator"].includes(staff.role)) {
      return respond({ error: "Недостаточно прав для выпуска карточек" }, 403, origin);
    }

    const body = await req.json().catch(() => ({}));
    const count = Number(body.count);

    if (!Number.isInteger(count) || count < 1 || count > 50) {
      return respond({ error: "За один раз можно выпустить от 1 до 50 карточек" }, 400, origin);
    }

    const createdIds: string[] = [];
    const cards: Array<{ wallet_code: string; username: string; recovery_code: string }> = [];

    try {
      for (let index = 0; index < count; index++) {
        let created = false;

        for (let attempt = 0; attempt < 4 && !created; attempt++) {
          const walletCode = randomCode(10);
          const username = "wallet_" + walletCode.toLowerCase();
          const email = username + "@login.gorizont.invalid";
          const recoveryCode = randomCode(16);

          const { data: account, error: accountError } = await admin.auth.admin.createUser({
            email,
            password: recoveryCode,
            email_confirm: true,
            user_metadata: {
              account_type: "gorizont_qr_wallet",
              wallet_version: 1,
            },
          });

          if (accountError || !account.user) {
            // A collision is extraordinarily unlikely; retry with a new random code.
            if (accountError?.message?.toLowerCase().includes("already")) continue;
            throw new Error("Не удалось создать игровую карточку.");
          }

          const { error: profileError } = await admin.from("participants").insert({
            id: account.user.id,
            full_name: "Игровой кошелёк",
            nickname: "Карточка " + walletCode,
            username,
          });

          if (profileError) {
            await admin.auth.admin.deleteUser(account.user.id);
            if (profileError.code === "23505") continue;
            throw new Error("Не удалось создать профиль игровой карточки.");
          }

          createdIds.push(account.user.id);
          cards.push({ wallet_code: walletCode, username, recovery_code: recoveryCode });
          created = true;
        }

        if (!created) throw new Error("Не удалось подобрать свободный номер карточки.");
      }
    } catch (error) {
      // Do not leave a half-created batch behind if card issuance fails.
      for (const id of createdIds) {
        await admin.auth.admin.deleteUser(id);
      }
      console.error("admin-create-wallets batch failed:", error);
      return respond({ error: error instanceof Error ? error.message : "Не удалось выпустить карточки" }, 500, origin);
    }

    // Recovery codes are returned once to the authenticated staff member and are never
    // stored in a public table or written to logs.
    return respond({ success: true, count: cards.length, cards }, 201, origin);
  } catch (error) {
    console.error("admin-create-wallets:", error);
    return respond({ error: "Внутренняя ошибка сервера" }, 500, origin);
  }
});
