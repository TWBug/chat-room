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
const clientId = crypto.randomUUID(); // 每個分頁一個 id，用來分辨「我」

const params = new URLSearchParams(location.search);
$("name").value = localStorage.getItem("chat-name") ?? "";
$("room").value = params.get("room") ?? "";

let channel;
let session; // { name, room }
let sentTimes = [];
let replyTo = null; // { id, name, preview }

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
$("join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = cleanName($("name").value);
  const room = cleanRoom($("room").value);
  localStorage.setItem("chat-name", name);
  session = { name, room };
  $("join").hidden = true;
  $("chat").hidden = false;
  $("room-title").textContent = `# ${room}`;
  history.replaceState(null, "", `?room=${encodeURIComponent(room)}`);
  joinRoom();
});

function joinRoom() {
  let synced = false; // 第一次同步前收到的 join 是「原本就在房間的人」，不顯示通知

  channel = supabase.channel(`room:${session.room}`, {
    config: {
      broadcast: { self: true }, // 自己發的訊息也會收到，畫面只從這裡渲染
      presence: { key: clientId },
    },
  });

  channel
    .on("broadcast", { event: "chat" }, ({ payload }) => renderChat(payload))
    .on("presence", { event: "sync" }, () => {
      synced = true;
      const count = Object.keys(channel.presenceState()).length;
      $("online").textContent = `· ${count} 人在線`;
    })
    .on("presence", { event: "join" }, ({ newPresences }) => {
      if (!synced) return;
      for (const p of newPresences) renderSystem(`${cleanName(p.name)} 加入了聊天室`);
    })
    .on("presence", { event: "leave" }, ({ leftPresences }) => {
      for (const p of leftPresences) renderSystem(`${cleanName(p.name)} 離開了聊天室`);
    })
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        setStatus("");
        await channel.track({ name: session.name });
        $("text").focus();
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        setStatus("連線中斷，重新連線中…"); // supabase-js 會自動重連
      } else if (status === "CLOSED") {
        setStatus("已斷線");
      }
    });

  setStatus("連線中…");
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

  const row = el("div", "row");
  row.append(content);
  const replyBtn = el("button", "reply-btn", "↩");
  replyBtn.type = "button";
  replyBtn.title = "回覆這則訊息";
  replyBtn.addEventListener("click", () => startReply(msg));
  row.append(replyBtn);
  li.append(row);

  append(li);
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
