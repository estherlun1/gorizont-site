import { getYandexGameRewards, isYandexPreviewSelected } from "./yandex-game-rewards-client.js";
// Координаты отличий указаны в процентах относительно каждой картинки.
const SUPABASE_URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
let supabasePromise = null;
async function getSupabase() {
 if (!supabasePromise) {
  supabasePromise = import("https://esm.sh/@supabase/supabase-js@2").then(({ createClient }) =>
   createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "gorizont-auth-session" }
   })
  );
 }
 return supabasePromise;
}
async function submitDailyReward(gameSlug, score, statusElement) {
 try {
  if (isYandexPreviewSelected()) {
   const rewards = await getYandexGameRewards();
   const result = await rewards.complete(gameSlug, score, []);
   statusElement.textContent = rewards.resultMessage(result);
   return;
  }
  const supabase = await getSupabase();
  const {data:{session}} = await supabase.auth.getSession();
  if(!session?.access_token){statusElement.textContent="Войди в аккаунт, чтобы получить горизонтики.";return;}
  const response=await fetch(SUPABASE_URL+"/functions/v1/complete-daily-game",{method:"POST",headers:{"Content-Type":"application/json","apikey":SUPABASE_PUBLISHABLE_KEY,"Authorization":"Bearer "+session.access_token},body:JSON.stringify({game_slug:gameSlug,score,idempotency_key:crypto.randomUUID()})});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||"Не удалось подтвердить результат");
  if(result.status==="awarded")statusElement.textContent="Начислено "+result.points_awarded+" горизонтиков!";
  else if(result.status==="daily_limit")statusElement.textContent="Ты уже получил(а) награду за эту игру сегодня.";
  else if(result.status==="duplicate_request")statusElement.textContent=result.points_awarded>0?"Награда уже начислена: "+result.points_awarded+" горизонтиков.":"Результат уже был отправлен.";
  else statusElement.textContent="Результат принят.";
 } catch(error) { console.error("Daily reward:",error);statusElement.textContent="Не удалось начислить горизонтики. Проверь подключение и попробуй ещё раз."; }
}

const levels = [
  {
    title: 'Домик у озера',
    instruction: 'Найди 7 отличий между картинками',
    total: 7,
    imageA: 'assets/find-difference/level-1-a.webp',
    imageB: 'assets/find-difference/level-1-b.webp',
    alt: 'Домик у озера',
    spots: [
      { id: 1, x: 34.5, y: 30, label: 'Крыша домика' },
      { id: 2, x: 16, y: 70, label: 'Рюкзак у забора' },
      { id: 3, x: 78, y: 75, label: 'Лодка у причала' },
      { id: 4, x: 20, y: 13, label: 'Птица на ветке' },
      { id: 5, x: 21.5, y: 54, scale: 0.72, label: 'Столик у дома' },
      { id: 6, x: 92, y: 9, label: 'Чайки' },
      { id: 7, x: 28, y: 93, label: 'Цветы у камней' }
    ]
  },
  {
    title: 'Вечер у костра',
    instruction: 'Найди 7 отличий между картинками',
    total: 7,
    imageA: 'assets/find-difference/level-2-a.webp',
    imageB: 'assets/find-difference/level-2-b.webp',
    alt: 'Вечер у костра в палаточном лагере',
    spots: [
      { id: 1, x: 8.2, y: 50.8, label: 'Гитара у палатки' },
      { id: 2, x: 10.8, y: 58.5, label: 'Кружка на пеньке' },
      { id: 3, x: 67.3, y: 33.2, label: 'Парусник на озере' },
      { id: 4, x: 66.8, y: 43.5, label: 'Утки на воде' },
      { id: 5, x: 81.2, y: 46.8, label: 'Полотенце на верёвке' },
      { id: 6, x: 80.8, y: 79.0, label: 'Книга на столе' },
      { id: 7, x: 94.0, y: 75.8, label: 'Фонарь справа' }
    ]
  },
  {
    title: 'Рыбалка у причала',
    instruction: 'Найди 7 отличий между картинками',
    total: 7,
    imageA: 'assets/find-difference/level-3-a.webp',
    imageB: 'assets/find-difference/level-3-b.webp',
    alt: 'Дети на рыбацком мостике у озера',
    spots: [
      { id: 1, x: 88, y: 77, label: 'Лодка у причала' },
      { id: 2, x: 8, y: 63, label: 'Рюкзак у дерева' },
      { id: 3, x: 76, y: 72, label: 'Спасательный круг' },
      { id: 4, x: 49, y: 73, label: 'Ведро на мостике' },
      { id: 5, x: 92, y: 55, label: 'Утки на воде' },
      { id: 6, x: 22, y: 9, label: 'Белка на площадке' },
      { id: 7, x: 76, y: 34, label: 'Флаг у домика' }
    ]
  }
  ,
  {
    title: 'Верёвочный городок',
    instruction: 'Найди 7 отличий между картинками',
    total: 7,
    imageA: 'assets/find-difference/level-4-a.webp',
    imageB: 'assets/find-difference/level-4-b.webp',
    alt: 'Дети проходят верёвочный маршрут среди деревьев',
    spots: [
      { id: 1, x: 61, y: 10, label: 'Птица в небе' },
      { id: 2, x: 51, y: 29, scale: 0.72, label: 'Флажок на гирлянде' },
      { id: 3, x: 70, y: 51, label: 'Парусник на озере' },
      { id: 4, x: 11, y: 80, label: 'Рюкзак у дерева' },
      { id: 5, x: 11, y: 94, label: 'Цветок у камней' },
      { id: 6, x: 68, y: 86, label: 'Компас на карте' },
      { id: 7, x: 85, y: 81, label: 'Термос на столе' }
    ]
  }
];

let levelIndex = 0;
let found = new Set();
let hintTimer = null;
let hintsUsed = 0;
let hintAttemptId = makeHintId();
let pendingHintRequest = null;
function makeHintId() {
  return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "hint-" + Date.now() + "-" + Math.random().toString(36).slice(2);
}
function nextHintCost() {
  return hintsUsed < 2 ? 0 : hintsUsed < 5 ? 5 : 10;
}
function syncHintButton() {
  const button = $('#hint-btn');
  if (!button) return;
  const cost = nextHintCost();
  const number = hintsUsed + 1;
  button.textContent = cost === 0
    ? "Подсказка · бесплатно (" + number + "/2)"
    : "Подсказка · " + cost + " горизонтиков";
}
let rewardRequestStarted = false;
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const status = $('#status');
const count = $('#found-count');
const win = $('#win-panel');
const nextButton = $('#next-level-btn');

function render() {
  rewardRequestStarted = false;
  syncHintButton();
  const level = levels[levelIndex];
  $('#level-title').textContent = level.title;
  $('.instruction').textContent = (window.GorizontPersonalityText ? window.GorizontPersonalityText.instruction()+' ' : '') + level.instruction;
  $('#total-count').textContent = level.total;
  count.textContent = found.size;
  const images = $$('.picture-wrap img');
  images[0].src = level.imageA;
  images[1].src = level.imageB;
  images[0].alt = `Картинка А: ${level.alt}`;
  images[1].alt = `Картинка Б: ${level.alt}`;
  win.hidden = true;
  nextButton.hidden = levelIndex >= levels.length - 1;
  $$$('.hotspots').forEach((layer) => {
    layer.innerHTML = '';
    level.spots.forEach((spot) => {
      const button = document.createElement('button');
      button.className = 'spot';
      button.type = 'button';
      button.style.left = `${spot.x}%`;
      button.style.top = `${spot.y}%`;
      if (spot.scale) button.style.setProperty('--spot-scale', spot.scale);
      button.setAttribute('aria-label', `Проверить отличие: ${spot.label}`);
      button.title = spot.label;
      button.addEventListener('click', () => checkSpot(spot));
      layer.appendChild(button);
    });
  });
  status.textContent = 'Удачи! Отличия можно искать на любой из двух картинок.';
  syncFound();
}

function checkSpot(spot) {
  if (found.has(spot.id)) return;
  found.add(spot.id);
  $$('.hotspots .spot').forEach((button, index) => {
    if (levels[levelIndex].spots[index]?.id === spot.id) button.classList.add('found');
  });
  count.textContent = found.size;
  status.textContent = `Отличие найдено! ${spot.label}.`;
  if (found.size === levels[levelIndex].total) {
    window.GorizontAchievements?.track('difference_level_completed');
    if (levelIndex === levels.length - 1) window.GorizontAchievements?.track('difference_all_completed');
    status.textContent = 'Все отличия найдены!';
    $('#win-title').textContent = `Ура, уровень «${levels[levelIndex].title}» пройден!`;
    if (window.GorizontPersonalityText) $('#win-personality').textContent = window.GorizontPersonalityText.win();
    $('#win-message').textContent = levelIndex < levels.length - 1
      ? 'Отличная работа! Готов попробовать следующий сюжет?'
      : 'Ты прошёл все доступные уровни. Скоро добавим новые приключения!';
    nextButton.hidden = levelIndex >= levels.length - 1;
    win.hidden = false;
    if(!rewardRequestStarted){
      rewardRequestStarted = true;
      const rewardMessage = $('#win-message');
      rewardMessage.textContent = 'Проверяем прохождение и начисляем горизонтики…';
      submitDailyReward('find_difference_' + (levelIndex + 1), 7, rewardMessage);
    }
  }
}

function syncFound() {
  $$$('.hotspots').forEach((layer) => [...layer.children].forEach((button, index) => {
    if (levels[levelIndex].spots[index] && found.has(levels[levelIndex].spots[index].id)) {
      button.classList.add('found');
    }
  }));
}

$('#reset-btn').addEventListener('click', () => {
  found.clear();
  render();
  status.textContent = `Начали заново. Найди все ${levels[levelIndex].total} отличий.`;
});
$('#again-btn').addEventListener('click', () => {
  levelIndex = 0;
  found.clear();
  hintsUsed = 0;
  hintAttemptId = makeHintId();
  pendingHintRequest = null;
  render();
});
nextButton.addEventListener('click', () => {
  if (levelIndex >= levels.length - 1) return;
  levelIndex += 1;
  found.clear();
  render();
});
async function showNextHint() {
  const remaining = levels[levelIndex].spots.filter((spot) => !found.has(spot.id));
  if (!remaining.length) return;
  const nextNumber = hintsUsed + 1;
  const cost = nextHintCost();

  if (cost > 0) {
    if (isYandexPreviewSelected()) {
      const rewards = await getYandexGameRewards();
      if (!pendingHintRequest) {
        pendingHintRequest = {
          idempotency_key: makeHintId(),
          hint_number: nextNumber
        };
      }
      const button = $("#hint-btn");
      button.disabled = true;
      try {
        const result = await rewards.hint(
          "find_difference", hintAttemptId, pendingHintRequest.hint_number,
          pendingHintRequest.idempotency_key,
        );
        if (result.status === "insufficient_funds") {
          status.textContent = "Не хватает горизонтиков: следующая подсказка стоит " + result.cost + ", а у тебя " + result.balance + ".";
          return;
        }
        hintsUsed = Math.max(hintsUsed, Number(result.hint_number) || nextNumber);
        pendingHintRequest = null;
        syncHintButton();
        status.textContent = "Списано " + (result.cost || 0) + " горизонтиков. Осталось: " + result.balance + ".";
      } catch (error) {
        status.textContent = error.message || "Не удалось применить подсказку. Попробуй ещё раз.";
        return;
      } finally {
        button.disabled = false;
      }
      return;
    }
    const supabase = await getSupabase();
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      status.textContent = "Первые две подсказки бесплатны. Для следующих войди в аккаунт: они стоят 5, затем 10 горизонтиков.";
      return;
    }
    if (!pendingHintRequest) {
      pendingHintRequest = {
        idempotency_key: makeHintId(),
        hint_number: nextNumber
      };
    }
    const button = $('#hint-btn');
    button.disabled = true;
    try {
      const response = await fetch(SUPABASE_URL + "/functions/v1/use-game-hint", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_PUBLISHABLE_KEY,
          "Authorization": "Bearer " + session.access_token
        },
        body: JSON.stringify({
          game_slug: "find_difference",
          attempt_id: hintAttemptId,
          hint_number: pendingHintRequest.hint_number,
          idempotency_key: pendingHintRequest.idempotency_key
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Не удалось применить подсказку.");
      if (result.status === "insufficient_funds") {
        status.textContent = "Не хватает горизонтиков: следующая подсказка стоит " + result.cost + ", а у тебя " + result.balance + ".";
        return;
      }
      hintsUsed = Math.max(hintsUsed, Number(result.hint_number) || nextNumber);
      pendingHintRequest = null;
      syncHintButton();
      status.textContent = "Списано " + (result.cost || 0) + " горизонтиков. Осталось: " + result.balance + ".";
    } catch (error) {
      status.textContent = error.message || "Не удалось применить подсказку. Попробуй ещё раз.";
      return;
    } finally {
      button.disabled = false;
    }
  } else {
    hintsUsed = nextNumber;
    syncHintButton();
    status.textContent = "Подсказка " + nextNumber + " из 2 — бесплатно.";
  }

  const target = remaining[0];
  const currentSpots = levels[levelIndex].spots;
  // Подсвечиваем соответствующую точку на ОБЕИХ картинках.
  // $ возвращает массив элементов; одиночный $ здесь использовать нельзя.
  $$('.hotspots').forEach((layer) => {
    [...layer.querySelectorAll('.spot')].forEach((button, index) => {
      if (currentSpots[index]?.id === target.id) {
        button.classList.remove('hint');
        // Перезапуск анимации, если пользователь нажал подсказку повторно.
        void button.offsetWidth;
        button.classList.add('hint');
      }
    });
  });
  const prefix = cost > 0 ? "Списано " + cost + " горизонтиков. " : "";
  status.textContent = prefix + "Подсказка: отличие находится в области «" + target.label + "». Ищи мигающий кружок на любой из картинок.";
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    $$('.spot.hint').forEach((button) => button.classList.remove('hint'));
  }, 3000);
}
$('#hint-btn').addEventListener('click', showNextHint);

render();
