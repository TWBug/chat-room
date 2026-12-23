import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const MAX_TEXT = 500;
const MAX_NAME = 20;
const MAX_QUOTE = 80; // 引用時保留的字數
const RATE_WINDOW_MS = 5000; // 每 5 秒最多 8 則
const RATE_MAX = 8;

// 貼圖清單：收到的貼圖只接受這裡有的 id
const STICKERS = {
  smile: "😀", lol: "😂", touched: "🥹", love: "😍",
  cool: "😎", think: "🤔", cry: "😭", angry: "😡",
  ok: "👍", clap: "👏", thanks: "🙏", party: "🎉",
  heart: "❤️", fire: "🔥", perfect: "💯", hi: "👋",
};

const $ = (id) => document.getElementById(id);

if (!SUPABASE_URL || !SUPABASE_KEY) {
  $("join-form").hidden = true;
  $("config-error").hidden = false;
  throw new Error("請先在 config.js 填入 Supabase 設定");
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------- Cookie：記住暱稱和瀏覽器 id ----------
const COOKIE_DAYS = 365;
const COOKIE_PATH = location.pathname.replace(/[^/]*$/, ""); // 只限這個網站目錄，例如 /chat-room/

function getCookie(name) {
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null;
}

function setCookie(name, value) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${COOKIE_DAYS * 86400}; Path=${COOKIE_PATH}; SameSite=Lax${secure}`;
}

// 同一個瀏覽器的所有分頁共用一個 id：多開分頁算同一個人（不會被同名檢查擋、在線／已讀不重複算）
const clientId = getCookie("chat-id") || crypto.randomUUID();
setCookie("chat-id", clientId); // 每次造訪順便延長期限

const savedName = getCookie("chat-name") ?? localStorage.getItem("chat-name"); // 舊版存在 localStorage
localStorage.removeItem("chat-name");
if (savedName) setCookie("chat-name", savedName);

const params = new URLSearchParams(location.search);
$("name").value = savedName ?? "";
$("room").value = params.get("room") ?? "";

let channel;
let session; // { name, room }
let sentTimes = [];
let replyTo = null; // { id, name, preview }

// ---------- 已讀 ----------
// 別人的訊息出現在畫面上、而且分頁在前景時，就廣播「我讀了這些 mid」。
// 自己的訊息則統計有多少不同的人回報讀過，顯示「已讀 N」。
const myMids = new Set(); // 我發出的訊息
const readers = new Map(); // 我的訊息 mid → Set(讀過的 clientId)
const visibleUnread = new Map(); // 別人的訊息：mid → li，目前在畫面上但還沒回報
let pendingReads = [];
let readTimer = null;

const readObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const mid = e.target.dataset.mid;
      if (e.isIntersecting) visibleUnread.set(mid, e.target);
      else visibleUnread.delete(mid);
    }
    reportVisible();
  },
  { root: $("messages"), threshold: 0.6 },
);

function reportVisible() {
  if (document.visibilityState !== "visible" || !channel) return;
  for (const [mid, li] of visibleUnread) {
    pendingReads.push(mid);
    readObserver.unobserve(li); // 每則只回報一次
  }
  visibleUnread.clear();
  // 稍微延遲，把一次捲動看到的多則訊息合併成一個廣播，省訊息額度
  if (pendingReads.length && !readTimer) readTimer = setTimeout(flushReads, 400);
}

function flushReads() {
  readTimer = null;
  if (!channel) return;
  while (pendingReads.length) {
    const mids = pendingReads.splice(0, 50);
    channel.send({ type: "broadcast", event: "read", payload: { reader: clientId, mids } });
  }
}

document.addEventListener("visibilitychange", reportVisible);

function onRead(payload) {
  const reader = cleanId(payload?.reader);
  if (!reader || reader === clientId || !Array.isArray(payload.mids)) return;
  for (const raw of payload.mids.slice(0, 50)) {
    const mid = cleanId(raw);
    if (!myMids.has(mid)) continue; // 只統計自己的訊息
    if (!readers.has(mid)) readers.set(mid, new Set());
    readers.get(mid).add(reader);
    updateReceipt(mid);
  }
}

function updateReceipt(mid) {
  const node = $("messages").querySelector(`li[data-mid="${CSS.escape(mid)}"] .receipt`);
  if (!node) return;
  const count = readers.get(mid)?.size ?? 0;
  node.textContent = count ? `已讀 ${count}` : "";
}

function resetReceipts() {
  myMids.clear();
  readers.clear();
  visibleUnread.clear();
  pendingReads = [];
  clearTimeout(readTimer);
  readTimer = null;
  readObserver.disconnect();
}

// ---------- 工具 ----------
function cleanName(s) {
  return String(s ?? "").trim().slice(0, MAX_NAME) || "匿名";
}

function cleanRoom(s) {
  const r = String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  return r || "lobby";
}

function cleanId(s) {
  return String(s ?? "").slice(0, 64);
}

/** 訊息的簡短預覽，用在引用 */
function previewOf(msg) {
  if (msg.sticker) return `[貼圖] ${STICKERS[msg.sticker] ?? ""}`;
  return String(msg.text ?? "").slice(0, MAX_QUOTE);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // 一律 textContent，避免 XSS
  return node;
}

// ---------- 進入房間 ----------
/** 比對暱稱用：忽略大小寫、全形半形 */
function nameKey(name) {
  return cleanName(name).normalize("NFKC").toLowerCase();
}

/** 房間裡除了自己以外的在線者 */
function others(ch) {
  return Object.entries(ch.presenceState())
    .filter(([key]) => key !== clientId)
    .flatMap(([key, list]) => list.map((p) => ({ key, name: p.name, joinedAt: Number(p.joinedAt) || 0 })));
}

$("join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  startJoin();
});

function startJoin() {
  if (channel) return; // 檢查中，避免重複送出
  const name = cleanName($("name").value);
  const room = cleanRoom($("room").value);
  setCookie("chat-name", name);
  session = { name, room };
  showJoinError("");
  setJoinBusy(true);
  joinRoom();
}

// 換暱稱：離開房間回到暱稱頁
$("change-name").addEventListener("click", () => {
  if (channel) kick(channel, "");
});

function joinRoom() {
  const ch = supabase.channel(`room:${session.room}`, {
    config: {
      broadcast: { self: true }, // 自己發的訊息也會收到，畫面只從這裡渲染
      presence: { key: clientId },
    },
  });
  channel = ch;

  let subscribed = false;
  let firstSync = false;
  let accepted = false; // 暱稱檢查通過、已進入聊天室
  let joinedAt = 0;

  // 第一次拿到在線名單後才決定能不能進：同名就擋下
  async function decide() {
    if (accepted || channel !== ch) return;
    const mine = nameKey(session.name);
    if (others(ch).some((p) => nameKey(p.name) === mine)) {
      kick(ch, `「${session.name}」已經有人在用了，換一個暱稱吧`);
      return;
    }
    accepted = true;
    joinedAt = Date.now();
    await ch.track({ name: session.name, joinedAt });
    enterChat();
  }

  // 兩個人幾乎同時用同一個名字進房：較晚進來的退出（同時間就比 id），兩邊判斷結果一致
  function resolveConflict() {
    const mine = nameKey(session.name);
    const lose = others(ch).some(
      (p) => nameKey(p.name) === mine && (p.joinedAt < joinedAt || (p.joinedAt === joinedAt && p.key < clientId)),
    );
    if (lose) kick(ch, `「${session.name}」剛被別人使用了，換一個暱稱吧`);
  }

  ch.on("broadcast", { event: "chat" }, ({ payload }) => accepted && renderChat(payload))
    .on("broadcast", { event: "read" }, ({ payload }) => accepted && onRead(payload))
    .on("presence", { event: "sync" }, () => {
      if (!firstSync) {
        firstSync = true;
        if (subscribed) decide();
      }
      if (!accepted) return;
      $("online").textContent = `· ${Object.keys(ch.presenceState()).length} 人在線`;
      resolveConflict();
    })
    .on("presence", { event: "join" }, ({ currentPresences, newPresences }) => {
      if (!accepted) return; // 進房前收到的是原本就在的人，不顯示通知
      if (currentPresences.length) return; // 同一個人多開分頁或重連，不算新加入
      renderSystem(`${cleanName(newPresences[0]?.name)} 加入了聊天室`);
    })
    .on("presence", { event: "leave" }, ({ currentPresences, leftPresences }) => {
      if (!accepted) return;
      if (currentPresences.length) return; // 還有其他分頁在線，不算離開
      renderSystem(`${cleanName(leftPresences[0]?.name)} 離開了聊天室`);
    })
    .subscribe(async (status) => {
      if (channel !== ch) return;
      if (status === "SUBSCRIBED") {
        setStatus("");
        if (accepted) {
          await ch.track({ name: session.name, joinedAt }); // 斷線重連後重新上線
          return;
        }
        subscribed = true;
        if (firstSync) decide();
        else setTimeout(() => { firstSync = true; decide(); }, 3000); // 保險：沒收到名單也不要卡住
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        if (accepted) setStatus("連線中斷，重新連線中…"); // supabase-js 會自動重連
        else showJoinError("連線失敗，重試中…");
      }
    });
}

function enterChat() {
  setJoinBusy(false);
  $("join").hidden = true;
  $("chat").hidden = false;
  $("room-title").textContent = `# ${session.room}`;
  history.replaceState(null, "", `?room=${encodeURIComponent(session.room)}`);
  $("text").focus();
}

/** 離開頻道、回到暱稱頁並顯示原因 */
function kick(ch, reason) {
  if (channel === ch) channel = null;
  supabase.removeChannel(ch);
  clearReply();
  resetReceipts();
  stickerPanel.hidden = true;
  $("messages").replaceChildren();
  $("online").textContent = "";
  $("chat").hidden = true;
  $("join").hidden = false;
  setJoinBusy(false);
  showJoinError(reason);
  $("name").select();
}

function setJoinBusy(busy) {
  const btn = $("join-form").querySelector("button");
  btn.disabled = busy;
  btn.textContent = busy ? "檢查暱稱中…" : "進入";
}

function showJoinError(text) {
  $("join-error").textContent = text;
  $("join-error").hidden = !text;
}

// ---------- 送出 ----------
async function send(content) {
  if (!channel) return false;

  const now = Date.now();
  sentTimes = sentTimes.filter((t) => now - t < RATE_WINDOW_MS);
  if (sentTimes.length >= RATE_MAX) {
    renderSystem("發送太快了，請稍等一下");
    return false;
  }
  sentTimes.push(now);

  const payload = {
    mid: crypto.randomUUID(),
    sender: clientId,
    name: session.name,
    ts: now,
    ...content,
  };
  if (replyTo) payload.reply = replyTo;
  myMids.add(payload.mid);

  clearReply();
  const status = await channel.send({ type: "broadcast", event: "chat", payload });
  if (status !== "ok") {
    renderSystem("訊息送出失敗，請再試一次");
    return false;
  }
  return true;
}

$("send-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("text").value.trim().slice(0, MAX_TEXT);
  if (!text) return;
  $("text").value = "";
  send({ text });
  $("text").focus();
});

// ---------- 貼圖 ----------
const stickerPanel = $("sticker-panel");
for (const [id, emoji] of Object.entries(STICKERS)) {
  const btn = el("button", "sticker-option", emoji);
  btn.type = "button";
  btn.title = id;
  btn.addEventListener("click", () => {
    stickerPanel.hidden = true;
    send({ sticker: id });
    $("text").focus();
  });
  stickerPanel.append(btn);
}

$("sticker-toggle").addEventListener("click", (e) => {
  e.stopPropagation();
  stickerPanel.hidden = !stickerPanel.hidden;
});

document.addEventListener("click", (e) => {
  if (!stickerPanel.hidden && !stickerPanel.contains(e.target)) stickerPanel.hidden = true;
});

// ---------- 引用 ----------
function startReply(msg) {
  replyTo = { id: msg.mid, name: msg.name, preview: previewOf(msg) };
  $("reply-name").textContent = `回覆 ${msg.name}`;
  $("reply-preview").textContent = replyTo.preview;
  $("reply-bar").hidden = false;
  $("text").focus();
}

function clearReply() {
  replyTo = null;
  $("reply-bar").hidden = true;
}

$("reply-cancel").addEventListener("click", clearReply);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    clearReply();
    stickerPanel.hidden = true;
  }
});

function jumpTo(mid) {
  const target = $("messages").querySelector(`li[data-mid="${CSS.escape(mid)}"]`);
  if (!target) {
    renderSystem("原訊息不在畫面上（可能是你加入之前傳的）");
    return;
  }
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("flash");
  void target.offsetWidth; // 重新觸發動畫
  target.classList.add("flash");
}

// ---------- 渲染 ----------
function renderChat(raw) {
  // 別人送來的內容不可信：逐欄位驗證、截斷
  const msg = {
    mid: cleanId(raw.mid) || crypto.randomUUID(),
    sender: cleanId(raw.sender),
    name: cleanName(raw.name),
    ts: Number(raw.ts) || Date.now(),
  };
  if (raw.sticker !== undefined) {
    if (!Object.hasOwn(STICKERS, raw.sticker)) return;
    msg.sticker = raw.sticker;
  } else {
    msg.text = String(raw.text ?? "").slice(0, MAX_TEXT);
    if (!msg.text) return;
  }

  const li = el("li");
  li.dataset.mid = msg.mid;
  if (msg.sender === clientId) li.classList.add("mine");

  li.append(el("div", "meta", `${msg.name} · ${formatTime(msg.ts)}`));

  // LINE 式引用：被引用的內容放在泡泡內上方，點一下跳回原訊息
  let quote = null;
  if (raw.reply && typeof raw.reply === "object") {
    const replyId = cleanId(raw.reply.id);
    quote = el("button", "quote");
    quote.type = "button";
    quote.append(
      el("span", "quote-name", cleanName(raw.reply.name)),
      el("span", "quote-text", String(raw.reply.preview ?? "").slice(0, MAX_QUOTE + 10)),
    );
    quote.addEventListener("click", () => jumpTo(replyId));
  }

  let content;
  if (msg.sticker) {
    content = el("div", "sticker-wrap");
    if (quote) content.append(quote);
    content.append(el("div", "sticker", STICKERS[msg.sticker]));
  } else {
    content = el("div", "bubble");
    if (quote) content.append(quote);
    content.append(el("div", "bubble-text", msg.text));
  }
  addLongPress(content, () => startReply(msg));

  const mine = msg.sender === clientId;
  const row = el("div", "row");
  row.append(content);
  if (mine) row.append(el("span", "receipt")); // 「已讀 N」，顯示在自己泡泡的左邊
  const replyBtn = el("button", "reply-btn", "↩");
  replyBtn.type = "button";
  replyBtn.title = "回覆這則訊息";
  replyBtn.addEventListener("click", () => startReply(msg));
  row.append(replyBtn);
  li.append(row);

  append(li);
  if (mine) updateReceipt(msg.mid);
  else readObserver.observe(li);
}

/** 手機長按（約 0.5 秒）觸發回覆，像 LINE 一樣 */
function addLongPress(node, onLongPress) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let touching = false;
  const cancel = () => {
    clearTimeout(timer);
    setTimeout(() => (touching = false), 600);
  };
  node.addEventListener("touchstart", (e) => {
    touching = true;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    timer = setTimeout(() => {
      navigator.vibrate?.(15);
      onLongPress();
    }, 500);
  }, { passive: true });
  node.addEventListener("touchmove", (e) => {
    const t = e.touches[0];
    if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) cancel();
  }, { passive: true });
  node.addEventListener("touchend", cancel);
  node.addEventListener("touchcancel", cancel);
  // 觸控長按時不跳出系統選單；電腦右鍵照常
  node.addEventListener("contextmenu", (e) => {
    if (touching) e.preventDefault();
  });
}

function renderSystem(text) {
  append(el("li", "system", `${text} · ${formatTime(Date.now())}`));
}

function append(li) {
  const list = $("messages");
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(li);
  if (atBottom) list.scrollTop = list.scrollHeight;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function setStatus(text) {
  $("status").textContent = text;
}

// ---------- 自動進房 ----------
// cookie 裡有暱稱就直接進入（被同名擋下時會停在暱稱頁顯示原因）
if (savedName) startJoin();
