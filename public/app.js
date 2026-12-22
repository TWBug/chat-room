import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const MAX_TEXT = 500;
const MAX_NAME = 20;
const RATE_WINDOW_MS = 5000; // 每 5 秒最多 8 則
const RATE_MAX = 8;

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

function cleanName(s) {
  return String(s ?? "").trim().slice(0, MAX_NAME) || "匿名";
}

function cleanRoom(s) {
  const r = String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  return r || "lobby";
}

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

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("text").value.trim().slice(0, MAX_TEXT);
  if (!text || !channel) return;

  const now = Date.now();
  sentTimes = sentTimes.filter((t) => now - t < RATE_WINDOW_MS);
  if (sentTimes.length >= RATE_MAX) {
    renderSystem("發送太快了，請稍等一下");
    return;
  }
  sentTimes.push(now);

  $("text").value = "";
  const status = await channel.send({
    type: "broadcast",
    event: "chat",
    payload: { id: clientId, name: session.name, text, ts: now },
  });
  if (status !== "ok") renderSystem("訊息送出失敗，請再試一次");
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

function renderChat(msg) {
  // 別人送來的內容不可信：重新截斷，並且只用 textContent 顯示
  const name = cleanName(msg.name);
  const text = String(msg.text ?? "").slice(0, MAX_TEXT);
  if (!text) return;

  const li = document.createElement("li");
  if (msg.id === clientId) li.className = "mine";
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${name} · ${formatTime(msg.ts)}`;
  const body = document.createElement("div");
  body.className = "bubble";
  body.textContent = text;
  li.append(meta, body);
  append(li);
}

function renderSystem(text) {
  const li = document.createElement("li");
  li.className = "system";
  li.textContent = `${text} · ${formatTime(Date.now())}`;
  append(li);
}

function append(li) {
  const list = $("messages");
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(li);
  if (atBottom) list.scrollTop = list.scrollHeight;
}

function formatTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function setStatus(text) {
  $("status").textContent = text;
}
