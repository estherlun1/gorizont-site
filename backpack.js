import { getYandexGameRewards, isYandexPreviewSelected } from "./yandex-game-rewards-client.js";
const SUPABASE_URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
let supabasePromise = null;
async function getSupabase() {
  if (!supabasePromise) {
    supabasePromise = import("https://esm.sh/@supabase/supabase-js@2").then(({ createClient }) =>
      createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
          storageKey: "gorizont-auth-session"
        }
      })
    );
  }
  return supabasePromise;
}

(function () {
  var TOWEL = '<svg viewBox="0 0 40 40"><rect x="8" y="3" width="24" height="34" rx="3" fill="#8fbcec"/><rect x="8" y="12" width="24" height="5" fill="#fff"/><rect x="8" y="23" width="24" height="5" fill="#fff"/></svg>';
  var COMB = '<svg viewBox="0 0 40 40"><rect x="3" y="9" width="34" height="9" rx="3" fill="#e08a3c"/><path d="M7 18v14M14 18v14M20 18v14M26 18v14M33 18v14" stroke="#e08a3c" stroke-width="3" stroke-linecap="round"/></svg>';

  // Нужные вещи: [значок, название]
  var GOOD = [
    ['👕', 'Футболка'], ['🩳', 'Шорты'], ['🧦', 'Носки'], ['🩲', 'Нижнее бельё'],
    ['🧢', 'Панама'], ['🧥', 'Тёплая кофта'], ['👖', 'Брюки'], ['👗', 'Наряд для дискотеки'],
    ['👟', 'Кроссовки'], ['🥾', 'Резиновые сапоги'], ['🪥', 'Зубная щётка'], ['🧼', 'Мыло'],
    ['🧴', 'Шампунь'], [TOWEL, 'Полотенце'], [COMB, 'Расчёска'], ['🌞', 'Крем от солнца']
  ];
  // Запрещённые вещи: [значок, название, почему нельзя]
  var BAD = [
    ['🍰', 'Торты и пирожные', 'кремовые сладости быстро портятся'],
    ['🥛', 'Йогурт и творожки', 'молочные продукты быстро портятся без холодильника'],
    ['🥗', 'Салат из дома', 'домашние салаты быстро портятся'],
    ['🌭', 'Колбаса и сосиски', 'колбасы и копчёности брать нельзя'],
    ['🍟', 'Чипсы и фри', 'в них слишком много добавок'],
    ['🥤', 'Газировка', 'сладкая газировка запрещена'],
    ['⚡', 'Энергетик', 'энергетические напитки запрещены'],
    ['🍜', 'Лапша быстрого приготовления', 'в ней много добавок'],
    ['🥜', 'Арахис', 'арахис запрещён'],
    ['🍓', 'Свежая клубника и малина', 'свежие ягоды брать нельзя'],
    ['🌶️', 'Острые соусы и кетчуп', 'острые соусы и кетчуп запрещены'],
    ['🥫', 'Консервы', 'закусочные консервы брать нельзя'],
    ['🍱', 'Еда, приготовленная дома', 'домашнюю еду в лагерь брать нельзя'],
    ['🐟', 'Сырая рыба', 'рыбу без готовки (строганину) брать нельзя']
  ];
  var CHEER = [
    'Отлично! Именно это пригодится.',
    'В точку! Рюкзак становится умнее.',
    'Так держать — ещё одна полезная вещь!',
    'Правильный выбор! Лагерь одобряет.',
    'Молодец! Место в рюкзаке потрачено не зря.',
    'Супер! Берём с собой.',
    'Есть! Такая вещь точно пригодится.'
  ];
  var GOOD_TALK = [
    ' пригодится в лагере — берём!',
    ' точно понадобится в лагере. Кладём!',
    ' отправляется в рюкзак. Хороший выбор!',
    ' — полезная вещь для смены. Забираем!',
    ' нам пригодится. Рюкзак говорит: «да!»'
  ];
  var BAD_TALK = [
    'Ой-ой! ',
    'Стоп, путешественник! ',
    'Хитрая ловушка! ',
    'Медведь бы такое тоже не взял. ',
    'Рюкзак качает головой: '
  ];
  var GOOD_IDS = [
  'good_01',
  'good_02',
  'good_03',
  'good_04',
  'good_05',
  'good_06',
  'good_07',
  'good_08',
  'good_09',
  'good_10',
  'good_11',
  'good_12',
  'good_13',
  'good_14',
  'good_15',
  'good_16'
];

var ITEMS = GOOD.map(function (g, i) {
  return {
    id: GOOD_IDS[i],
    e: g[0],
    n: g[1],
    ok: true
  };
}).concat(BAD.map(function (b) {
  return {
    e: b[0],
    n: b[1],
    ok: false,
    why: b[2]
  };
}));

var TOTAL = GOOD.length;

  function $(id) { return document.getElementById(id); }
  var left = $('left'), right = $('right'), stuff = $('stuff'), bag = $('bag'), say = $('say'),
      sayTx = $('sayTx'), bar = $('bar'), cnt = $('cnt'), win = $('win'), conf = $('confetti');
  var packed = 0, drag = null;
var packedItems = [];
  var completionKey = null;
  var rewardRequestStarted = false;

  async function submitBackpackResult() {
    var message = $('winMessage');
    if (rewardRequestStarted) return;
    rewardRequestStarted = true;

    if (!completionKey) {
      completionKey = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : "backpack-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    }

    if (message) message.textContent = "Проверяем результат и начисляем горизонтики...";

    try {
      if (isYandexPreviewSelected()) {
        const rewards = await getYandexGameRewards();
        const result = await rewards.complete("backpack", packedItems.length, packedItems.slice());
        if (message) message.textContent = rewards.resultMessage(result);
        return;
      }

      var supabase = await getSupabase();
      var sessionResult = await supabase.auth.getSession();
      var session = sessionResult.data && sessionResult.data.session;

      if (!session || !session.access_token) {
        if (message) {
          message.textContent = "Рюкзак собран! Чтобы получить горизонтики, войди в аккаунт и сыграй ещё раз.";
        }
        return;
      }

      var response = await fetch(SUPABASE_URL + "/functions/v1/complete-game", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + session.access_token
        },
        body: JSON.stringify({
          item_ids: packedItems.slice(),
          idempotency_key: completionKey
        })
      });

      var result = await response.json().catch(function () { return {}; });

      if (!response.ok) {
        throw new Error(result.error || "Не удалось проверить результат.");
      }

      if (result.status === "awarded") {
        if (message) message.textContent = "Отлично! Тебе начислено " + result.points_awarded + " горизонтиков Горизонта! ⭐";
      } else if (result.status === "daily_limit" || result.daily_limit) {
        if (message) message.textContent = "Рюкзак собран! Награду за эту игру сегодня ты уже получил. Попробуй снова завтра.";
      } else if (result.status === "duplicate_request") {
        if (message) message.textContent = "Результат уже принят сервером. Начислено горизонтиков: " + result.points_awarded + ".";
      } else {
        if (message) message.textContent = "Рюкзак собран! Сервер обработал результат.";
      }
    } catch (error) {
      console.error("Backpack reward error:", error);
      if (message) message.textContent = "Рюкзак собран, но не удалось отправить результат. Не закрывай страницу и попробуй обновить игру позже.";
    } finally {
      rewardRequestStarted = false;
    }
  }

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function talk(msg, cls) { sayTx.textContent = msg; say.className = 'say ' + cls; }
  function kick(el, cls) { el.classList.remove('pop', 'shake'); void el.offsetWidth; el.classList.add(cls); }
  function update() {
    bar.style.width = (packed / TOTAL * 100) + '%';
    cnt.textContent = packed + ' из ' + TOTAL;
  }

  function build() {
    left.innerHTML = right.innerHTML = stuff.innerHTML = '';
    packed = 0;
packedItems = [];
    completionKey = null;
    rewardRequestStarted = false;
    update();
    talk((window.GorizontPersonalityText?window.GorizontPersonalityText.instruction()+' ':'')+pick([
      'Поехали! Выбирай вещи для лагеря и перетаскивай их в рюкзак.',
      'Проверим твою лагерную интуицию: что действительно нужно взять?',
      'Рюкзак открыт! Собери всё полезное, а лишнее оставь дома.',
      'Твой квест начинается: найди вещи, которые пригодятся на смене!'
    ]), '');
    shuffle(ITEMS.slice()).forEach(function (it, i) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'item'; b._it = it;
      b.style.setProperty('--r', (Math.random() * 6 - 3).toFixed(1) + 'deg');
      b.innerHTML = '<span>' + it.e + '</span>' + it.n;
      b.addEventListener('pointerdown', down);
      b.addEventListener('click', function (e) { if (e.detail === 0) attempt(b, null); }); // с клавиатуры
      (i % 2 ? right : left).appendChild(b);
    });
  }

  // ---- перетаскивание ----
  function down(e) {
    if (drag || e.button) return;
    var t = e.currentTarget, r = t.getBoundingClientRect();
    drag = { t: t, id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, g: null };
    try { t.setPointerCapture(e.pointerId); } catch (_) {}
    t.addEventListener('pointermove', move);
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', cancel);
  }
  function over(e) {
    var r = bag.getBoundingClientRect();
    return e.clientX > r.left - 12 && e.clientX < r.right + 12 && e.clientY > r.top - 12 && e.clientY < r.bottom + 12;
  }
  function move(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.g) {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 8) return;
      var g = drag.t.cloneNode(true);
      g.classList.add('ghost'); g.style.width = drag.w + 'px';
      document.body.appendChild(g);
      drag.g = g; drag.t.classList.add('up');
    }
    drag.g.style.left = (e.clientX - drag.dx) + 'px';
    drag.g.style.top = (e.clientY - drag.dy) + 'px';
    bag.classList.toggle('hot', over(e));
  }
  function end() {
    var d = drag, t = d.t;
    t.removeEventListener('pointermove', move);
    t.removeEventListener('pointerup', up);
    t.removeEventListener('pointercancel', cancel);
    drag = null; bag.classList.remove('hot'); t.classList.remove('up');
    return d;
  }
  function up(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var hit = drag.g ? over(e) : true; // короткий тап = «положить в рюкзак»
    var d = end();
    if (hit) attempt(d.t, d.g); else back(d.t, d.g);
  }
  function cancel() { if (drag) { var d = end(); back(d.t, d.g); } }
  function back(t, g) {
    if (!g) return;
    var r = t.getBoundingClientRect();
    g.classList.add('back');
    g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
    setTimeout(function () { g.remove(); }, 380);
  }

  // ---- правильно / неправильно ----
  function attempt(t, g) {
  var it = t._it;

  if (it.ok) {
  if (g) g.remove();
  t.hidden = true;
  packed++;
  packedItems.push(it.id);
      var i = document.createElement('i');
      i.innerHTML = it.e; i.title = it.n; stuff.appendChild(i);
      kick(bag, 'pop'); update();
      talk('✅ ' + it.n + pick(GOOD_TALK) + ' ' + pick(CHEER), 'yes');
      if (packed === TOTAL) setTimeout(finish, 700);
    } else {
      window.GorizontAchievements?.track('backpack_forbidden_attempt');
      if (g) back(t, g); else kick(t, 'shake');
      kick(bag, 'shake');
      talk('✋ ' + pick(BAD_TALK) + it.n + ': ' + it.why + '. Оставляем дома!', 'no');
    }
  }

  function finish() {
    window.GorizontAchievements?.track('backpack_completed');
    conf.innerHTML = '';
    var em = ['🎉', '⭐', '✨', '🎒', '☀️'];
    for (var k = 0; k < 40; k++) {
      var s = document.createElement('span');
      s.textContent = pick(em);
      s.style.left = Math.random() * 100 + '%';
      s.style.animationDuration = (2.5 + Math.random() * 2.5) + 's';
      s.style.animationDelay = (Math.random() * 1.5) + 's';
      conf.appendChild(s);
    }
    win.hidden = false;
    var winPersonality = $('winPersonality');
    if (winPersonality && window.GorizontPersonalityText) winPersonality.textContent = window.GorizontPersonalityText.win();
    submitBackpackResult();
    $('again').focus();
  }
  $('again').addEventListener('click', function () { win.hidden = true; conf.innerHTML = ''; build(); });

  build();
})();
