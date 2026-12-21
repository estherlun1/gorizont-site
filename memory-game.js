import { getYandexGameRewards, isYandexPreviewSelected } from "./yandex-game-rewards-client.js";
(() => {
"use strict";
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

const SCENES = [
 {
  key:"picnic", title:"Лесной пикник", image:"assets/games/memory-picnic.webp",
  questions:[
   {q:"Какого цвета рюкзак?",a:["Жёлтый","Красный","Синий","Зелёный"],correct:0,why:"Слева на пледе стоит большой жёлтый рюкзак."},
   {q:"Какое животное сидит на пеньке?",a:["Заяц","Белка","Ёж","Лиса"],correct:1,why:"На пеньке справа сидит рыжая белка."},
   {q:"На каком инструменте играет девочка?",a:["На скрипке","На флейте","На гитаре","На укулеле"],correct:2,why:"Девочка играет на акустической гитаре."},
   {q:"Сколько бабочек видно на картинке?",a:["Одну","Две","Три","Четыре"],correct:1,why:"На иллюстрации две бабочки."},
   {q:"Какой рисунок изображён на термосе?",a:["Звезда","Горы","Сосна","Палатка"],correct:1,why:"На красном термосе белый знак с силуэтом гор."},
   {q:"Сколько книг лежит на пледе?",a:["Одна","Две","Три","Четыре"],correct:1,why:"На пледе рядом с рюкзаком лежат две книги."},
   {q:"Что находится рядом с фотоаппаратом справа?",a:["Компас","Бинокль","Термос","Фонарик"],correct:1,why:"Справа от фотоаппарата лежит чёрный бинокль."},
   {q:"Какой рисунок на кружке возле девочки?",a:["Белка","Медведь","Лиса","Гора"],correct:2,why:"На кружке возле девочки изображена мордочка лисы."},
   {q:"Какого цвета клетчатый плед?",a:["Сине-белый","Красно-белый","Зелёно-жёлтый","Оранжево-белый"],correct:1,why:"Плед красно-белый, в клетку."},
   {q:"Что написано на деревянной табличке?",a:["Лесная поляна","Лагерь друзей","Горизонт","Летний маршрут"],correct:2,why:"На табличке на дереве написано «Горизонт»."}
  ]
 },
 {
  key:"cabin", title:"Комната в лагере", image:"assets/games/memory-cabin.webp",
  questions:[
   {q:"Какой музыкальный инструмент стоит у левого края комнаты?",a:["Скрипка","Гитара","Барабан","Флейта"],correct:1,why:"У левого края комнаты стоит акустическая гитара."},
   {q:"Какая игрушка сидит на верхней кровати слева?",a:["Медвежонок","Заяц","Лисёнок","Белка"],correct:2,why:"На верхней левой кровати сидит плюшевая игрушка-лисёнок."},
   {q:"Кто спит на ковре между ребятами и фотоаппаратом?",a:["Щенок","Кот","Ёж","Белка"],correct:1,why:"На ковре свернулся клубочком спящий кот."},
   {q:"Какого цвета большой рюкзак справа?",a:["Синий","Красный","Жёлтый","Зелёный"],correct:2,why:"Справа у кровати стоит большой жёлтый рюкзак."},
   {q:"Какая головоломка лежит рядом с книгами?",a:["Пазл","Кубик Рубика","Домино","Шахматы"],correct:1,why:"На ковре рядом со стопкой книг лежит цветной кубик Рубика."},
   {q:"Что лежит на ковре рядом с фотоаппаратом?",a:["Компас","Фонарик","Бинокль","Ключи"],correct:2,why:"Справа от фотоаппарата лежит бинокль."},
   {q:"Что держит мальчик в руках?",a:["Карту","Открытую книгу","Фотоальбом","Блокнот"],correct:1,why:"Мальчик держит раскрытую книгу."},
   {q:"Что стоит на подоконнике слева?",a:["Ваза","Фонарик","Керосиновая лампа","Чайник"],correct:2,why:"На подоконнике слева горит керосиновая лампа."},
   {q:"Какие украшения развешаны под потолком?",a:["Бумажные фонарики","Звёздочки-гирлянды","Флажки с цифрами","Колокольчики"],correct:1,why:"Под потолком протянута гирлянда из светящихся звёздочек."},
   {q:"Что развешано на верёвочке перед окном?",a:["Открытки и фотографии","Носовые платки","Карты сокровищ","Листья"],correct:0,why:"На верёвочке перед окном закреплены фотографии и открытки."}
  ]
 },
 {
  key:"campfire", title:"Вечер у костра", image:"assets/games/memory-campfire.webp",
  questions:[
   {q:"Какая птица сидит на ветке над указателями?",a:["Сова","Ворона","Сорока","Дятел"],correct:0,why:"На ветке сверху сидит маленькая сова."},
   {q:"Сколько детей собрались у костра?",a:["Двое","Трое","Четверо","Пятеро"],correct:2,why:"Вокруг костра находятся четверо детей."},
   {q:"Что делает девочка с рыжими косами?",a:["Играет на гитаре","Помешивает котелок","Рисует карту","Жарит хлеб"],correct:1,why:"Девочка с рыжими косами помешивает еду в котелке над костром."},
   {q:"Что мальчик в оранжевой кофте держит над огнём?",a:["Сосиску","Маршмеллоу на палочке","Кружку","Фонарик"],correct:1,why:"Он жарит маршмеллоу на длинной палочке."},
   {q:"Какого цвета большой рюкзак у палатки слева?",a:["Синий","Жёлтый","Красный","Зелёный"],correct:1,why:"У палатки слева стоит большой жёлтый рюкзак."},
   {q:"Какое животное лежит рядом с костром в красной бандане?",a:["Лиса","Собака","Кот","Енот"],correct:1,why:"Рядом с костром лежит золотистая собака в красной бандане."},
   {q:"Кто свернулся клубочком на клетчатом пледе справа?",a:["Щенок","Белка","Кот","Заяц"],correct:2,why:"На пледе справа спит полосатый кот."},
   {q:"Что изображено на зелёной фляге рядом с аптечкой?",a:["Звезда","Горы","Ёлка","Рыба"],correct:1,why:"На зелёной фляге нарисован белый силуэт гор."},
   {q:"Какого цвета аптечка?",a:["Синяя","Зелёная","Красная","Жёлтая"],correct:2,why:"Аптечка рядом с флягой красная, с белым крестом."},
   {q:"Что лежит на деревянном ящике за флягой?",a:["Бинокль","Книга","Компас","Фонарик"],correct:0,why:"На ящике лежит чёрный бинокль."},
   {q:"Что девочка справа держит на коленях?",a:["Гитару","Блокнот для рисования","Поднос","Карту"],correct:1,why:"Девочка справа рисует в блокноте."},
   {q:"Что висит на ветке рядом с совой?",a:["Колокольчик","Ловец снов","Фонарик","Компас"],correct:1,why:"Рядом с совой на ветке висит ловец снов."},
   {q:"Какой предмет стоит на пне слева и светится?",a:["Свеча","Керосиновая лампа","Факел","Кружка"],correct:1,why:"На пне слева стоит зажжённая керосиновая лампа."},
   {q:"Что изображено на белой кружке у мальчика в зелёной кофте?",a:["Две ёлки","Медведь","Костёр","Горы"],correct:0,why:"На кружке нарисованы две зелёные ёлочки."},
   {q:"Какой предмет лежит перед фотоаппаратом ближе к нижнему краю картинки?",a:["Компас","Ложка","Ключ","Свисток"],correct:0,why:"Перед фотоаппаратом на земле лежит круглый компас."},
   {q:"Что находится рядом с компасом слева?",a:["Миска с ягодами","Кружка","Фонарик","Ботинок"],correct:0,why:"Рядом с компасом стоит миска с тёмными ягодами."},
   {q:"Какие фрукты лежат в миске внизу по центру?",a:["Груши и бананы","Яблоки и апельсины","Сливы и персики","Виноград и киви"],correct:1,why:"В миске внизу видны красные яблоки и оранжевые фрукты."},
   {q:"Что стоит на тарелке возле костра?",a:["Печенье","Бутерброды","Пирожки","Ягоды"],correct:0,why:"На тарелке возле костра лежит круглое печенье."},
   {q:"Что нарисовано на деревянных указателях справа?",a:["Только названия отрядов","Горы, палатка, волны и велосипед","Животные и птицы","Цифры и буквы"],correct:1,why:"На указателях изображены горы, палатка, волны и велосипед."},
   {q:"Что плавает у деревянного причала на озере?",a:["Парусник","Красная лодка","Каяк","Плот"],correct:1,why:"У причала на озере видна небольшая красная лодка."},
   {q:"Что висит между палаткой и деревьями над детьми?",a:["Гирлянда из лампочек и флажки","Верёвка с бельём","Сеть","Большой фонарь"],correct:0,why:"Над лагерем протянуты светящиеся лампочки и разноцветные флажки."},
   {q:"Что лежит рядом с картой внизу справа?",a:["Шишки","Ракушки","Мяч","Перчатки"],correct:0,why:"Рядом с картой лежат несколько сосновых шишек."},
   {q:"Какого цвета палатка слева?",a:["Синяя","Бежевая","Красная","Зелёная"],correct:1,why:"Большая палатка слева светло-бежевая."},
   {q:"Что находится на пне рядом с собакой?",a:["Кружка с рисунком костра","Книга","Фляга","Фонарик"],correct:0,why:"На пне рядом с собакой стоит белая кружка с изображением костра."},
   {q:"Сколько указателей видно на деревянном столбе справа?",a:["Три","Четыре","Пять","Шесть"],correct:1,why:"На столбе справа закреплены четыре деревянные стрелки."}
  ]
 },

 {
  key:"workshop", title:"Творческая мастерская у озера", image:"assets/games/memory-art-workshop.webp",
  questions:[
   {q:"Что держит в руках мальчик слева?",a:["Фотоаппарат","Бинокль","Фонарик","Компас"],correct:0,why:"Мальчик слева фотографирует друзей на фотоаппарат."},
   {q:"Чем занята рыжеволосая девочка?",a:["Читает книгу","Рисует картину","Играет на гитаре","Фотографирует"],correct:1,why:"Девочка пишет картину на мольберте."},
   {q:"Что изображено на картине на мольберте?",a:["Зимний лес","Горное озеро на закате","Морской берег","Городская улица"],correct:1,why:"На холсте виден пейзаж с горами, озером и закатным небом."},
   {q:"Что надето на шею мальчика, стоящего за художницей?",a:["Красный шарф","Наушники","Бинокль","Фотоаппарат"],correct:1,why:"На шее у мальчика висят большие тёмные наушники."},
   {q:"Какое животное спит на столе?",a:["Рыжая белка","Полосатый кот","Щенок","Ёж"],correct:1,why:"На столе свернулся клубочком полосатый кот."},
   {q:"Какого цвета кепка у мальчика с фотоаппаратом?",a:["Красная","Синяя","Светлая бежевая","Зелёная"],correct:2,why:"На мальчике светлая бежевая кепка с нашивками."},
   {q:"Что изображено на зелёной фляге справа?",a:["Луна","Горный силуэт","Рыба","Палатка"],correct:1,why:"На зелёной фляге нарисованы белые горы."},
   {q:"Какой рисунок на белой кружке рядом с фонарём?",a:["Две сосны","Лиса","Звезда","Костёр"],correct:0,why:"На кружке изображены две зелёные сосны."},
   {q:"Что стоит на столе в высокой ёмкости рядом с котом?",a:["Цветные карандаши","Кисти для рисования","Столовые ложки","Флажки"],correct:1,why:"В высокой белой ёмкости стоят кисти для рисования."},
   {q:"Какой предмет стоит рядом с книгами справа?",a:["Кубик Рубика","Мяч","Часы","Игрушечная машинка"],correct:0,why:"Возле стопки книг находится разноцветный кубик Рубика."},
   {q:"Сколько парусных лодок видно на озере?",a:["Одну","Две","Три","Четыре"],correct:1,why:"На озере видны две небольшие парусные лодки."},
   {q:"Что висит над сценой в глубине слева?",a:["Большая звезда","Красный флаг","Колокол","Фонарик"],correct:0,why:"Над сценой висит большая светящаяся звезда."},
   {q:"Какой музыкальный инструмент стоит на сцене?",a:["Барабан","Гитара","Саксофон","Аккордеон"],correct:1,why:"На сцене рядом с аппаратурой стоит гитара."},
   {q:"Какой спортивный инвентарь виден справа на заднем плане?",a:["Баскетбольное кольцо","Волейбольная сетка","Теннисный стол","Футбольные ворота"],correct:1,why:"На площадке справа натянута волейбольная сетка."},
   {q:"Что находится на отдельной деревянной стойке справа?",a:["Мишень для стрельбы","Доска объявлений","Карта лагеря","Часы"],correct:0,why:"Справа установлена круглая мишень для стрельбы из лука."},
   {q:"Какой предмет лежит на столе рядом с картой с красным крестиком?",a:["Компас","Ключ","Свисток","Ложка"],correct:0,why:"Рядом с картой лежит круглый компас."},
   {q:"Что нарисовано на карте в правой нижней части стола?",a:["Синяя звезда","Красный крестик","Зелёный круг","Жёлтая стрелка"],correct:1,why:"На карте в правой нижней части стола отмечен красный крестик."},
   {q:"Что лежит рядом с раскрытым блокнотом с рисунками растений?",a:["Шишка","Ракушка","Мячик","Связка ключей"],correct:0,why:"Рядом с блокнотом лежит сосновая шишка."},
   {q:"Какой фрукт лежит слева на столе целиком?",a:["Груша","Красное яблоко","Апельсин","Банан"],correct:1,why:"Слева на столе лежит целое красное яблоко."},
   {q:"Что лежит рядом с целым яблоком?",a:["Половинка яблока","Лимон","Персик","Груша"],correct:0,why:"Рядом с яблоком лежит его половинка."},
   {q:"Что находится в небольшой миске возле палитры?",a:["Клубника","Черника или голубика","Орехи","Конфеты"],correct:1,why:"В миске лежат небольшие тёмно-синие ягоды."},
   {q:"Какого цвета фартук/кофта у девочки, которая рисует?",a:["Синяя","Светлая кремовая","Красная","Фиолетовая"],correct:1,why:"На художнице светлая кремовая кофта."},
   {q:"Что украшает верёвку над лагерем справа?",a:["Бумажные флажки","Красные фонари","Ракушки","Ленты одного цвета"],correct:0,why:"Над лагерем развешаны разноцветные треугольные флажки."},
   {q:"Что стоит на деревянном столике слева и светится?",a:["Свеча","Керосиновая лампа","Настольная лампа","Фонарик телефона"],correct:1,why:"Слева на столике горит керосиновая лампа."},
   {q:"Какой символ виден на верхней стрелке деревянного указателя слева?",a:["Костёр","Солнце","Книга","Палатка"],correct:0,why:"На верхней стрелке указателя изображён костёр."},
   {q:"Какого цвета волосы у девочки, которая сидит справа и смотрит на картину?",a:["Рыжие","Тёмные","Светлые блондинистые","Розовые"],correct:1,why:"У девочки справа тёмные волосы, заплетённые в косу."},
   {q:"Что стоит за мольбертом рядом с художницей?",a:["Стул","Маленькая табуретка","Корзина","Гитарный усилитель"],correct:1,why:"Рядом с мольбертом видна небольшая деревянная табуретка."},
   {q:"Какой формы палитра с красками на столе?",a:["Круглая","Прямоугольная","Треугольная","Овальная"],correct:0,why:"Палитра с разноцветными красками имеет округлую форму."}
  ]
 }

];
const LEVELS = {
 easy:{label:"Лёгкий",seconds:90,count:5},
 medium:{label:"Средний",seconds:90,count:8},
 hard:{label:"Сложный",seconds:90,count:10}
};
const $=id=>document.getElementById(id);
const screens=["startScreen","memoryScreen","quizScreen","resultScreen"];
let levelKey="medium",scene=null,questions=[],index=0,score=0,timerId=null,remaining=0,locked=false;
function show(id){screens.forEach(x=>$(x).classList.toggle("hidden",x!==id));window.scrollTo({top:0,behavior:"smooth"});}
function shuffle(arr){const a=arr.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
function formatTime(s){return `00:${String(s).padStart(2,"0")}`;}
function chooseScene(){
 // Один и тот же сюжет для всех игроков в течение московского календарного дня.
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
 const dateKey=parts.find(x=>x.type==="year").value+parts.find(x=>x.type==="month").value+parts.find(x=>x.type==="day").value;
 let hash=2166136261;
 for(let i=0;i<dateKey.length;i++){hash^=dateKey.charCodeAt(i);hash=Math.imul(hash,16777619);}
 scene=SCENES[(hash>>>0)%SCENES.length];
 $("memoryScreen").querySelector(".art").src=scene.image;
 const memoryLead=$("memoryScreen").querySelector(".lead");
 if(memoryLead&&window.GorizontPersonalityText) memoryLead.textContent=window.GorizontPersonalityText.instruction()+" Постарайся запомнить цвета, предметы и мелкие детали. Когда время закончится, картинка исчезнет.";
}
function start(level){
 levelKey=level;const cfg=LEVELS[level];chooseScene();
 questions=shuffle(scene.questions).slice(0,cfg.count);index=0;score=0;locked=false;remaining=cfg.seconds;
 $("memoryTimer").textContent=formatTime(remaining);$("memoryTimer").classList.remove("warning");show("memoryScreen");
 clearInterval(timerId);
 timerId=setInterval(()=>{remaining--; $("memoryTimer").textContent=formatTime(remaining);if(remaining<=10)$("memoryTimer").classList.add("warning");if(remaining<=0){clearInterval(timerId);beginQuiz();}},1000);
}
function beginQuiz(){clearInterval(timerId);show("quizScreen");renderQuestion();}
function renderQuestion(){
 locked=false;const q=questions[index],total=questions.length;
 $("questionCount").textContent=`Вопрос ${index+1} из ${total}`;$("scoreCount").textContent=`Верно: ${score}`;
 $("progressBar").style.width=`${index/total*100}%`;$("questionText").textContent=q.q;$("feedback").textContent="";$("nextButton").classList.add("hidden");
 const answers=$("answers");answers.replaceChildren();
 const opts=shuffle(q.a.map((label,i)=>({label,correct:i===q.correct})));
 opts.forEach(opt=>{const btn=document.createElement("button");btn.type="button";btn.className="answer";btn.textContent=opt.label;btn.addEventListener("click",()=>choose(btn,opt,q));answers.appendChild(btn);});
}
function choose(btn,opt,q){
 if(locked)return;locked=true;const buttons=[...$("answers").querySelectorAll("button")];
 buttons.forEach(b=>{b.disabled=true;if(b.textContent===q.a[q.correct])b.classList.add("correct");});
 if(opt.correct){score++;$("feedback").textContent="Верно! Отличная память! ⭐";}
 else{btn.classList.add("wrong");$("feedback").textContent=`Почти! Правильный ответ: ${q.a[q.correct]}.`;}
 $("scoreCount").textContent=`Верно: ${score}`;$("nextButton").textContent=index===questions.length-1?"Результат →":"Дальше →";$("nextButton").classList.remove("hidden");
}
function finish(){
 window.GorizontAchievements?.track("memory_completed");
 if(score===questions.length) window.GorizontAchievements?.track("memory_perfect");
 show("resultScreen");const total=questions.length,percent=score/total;
 $("resultTitle").textContent=percent===1?"Безупречная память!":percent>=.7?"Отличная память!":percent>=.4?"Хорошая попытка!":"Попробуй ещё раз!";
 $("resultSubtitle").textContent=`Сюжет: ${scene.title}. Уровень: ${LEVELS[levelKey].label}. Ты ответил правильно на ${score} из ${total} вопросов.`;
 $("resultScore").textContent=`${score} / ${total}`;
 if (window.GorizontPersonalityText) $("resultPersonality").textContent = window.GorizontPersonalityText.win();
 const rewardStatus=$("resultSubtitle"); rewardStatus.textContent += " Проверяем результат…"; submitDailyReward("memory_"+levelKey,score,rewardStatus);
 const list=$("reviewList");list.replaceChildren();
 questions.forEach((q,i)=>{const item=document.createElement("div");item.className="review-item";const title=document.createElement("b");title.textContent=`${i+1}. ${q.q}`;const answer=document.createElement("div");answer.textContent=`Правильный ответ: ${q.a[q.correct]}. ${q.why}`;item.append(title,answer);list.appendChild(item);});
}
document.querySelectorAll("[data-level]").forEach(btn=>btn.addEventListener("click",()=>start(btn.dataset.level)));
$("nextButton").addEventListener("click",()=>{index++;if(index>=questions.length)finish();else renderQuestion();});
$("replayButton").addEventListener("click",()=>show("startScreen"));
})();
