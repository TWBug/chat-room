# chat-room

免登入的線上聊天室。輸入暱稱、選一個房間就能聊。純靜態網站，部署在 GitHub Pages。

## 功能

- 暱稱 + 房間（`?room=名稱`），在線人數、加入／離開通知
- **貼圖**：輸入框左邊的 😀 打開貼圖面板（清單在 `app.js` 的 `STICKERS`）
- **LINE 式回覆**：電腦滑過訊息點 ↩，手機長按訊息；被引用的內容顯示在泡泡上方，點一下跳回原訊息

## 架構

- **前端**：純 HTML/CSS/JS（`public/`），不需要建置。
- **即時通訊**：Supabase Realtime
  - Broadcast：轉發聊天訊息，不寫入資料庫
  - Presence：在線人數、加入／離開通知
- **沒有資料庫、沒有自己的伺服器**。訊息不保存，新加入的人只看得到加入之後的訊息。

## 設定 Supabase

1. 到 [supabase.com](https://supabase.com) 建立一個新專案（和 travel-split 分開）。
2. Project Settings → API，複製 **Project URL** 和 **publishable（anon）key**。
3. 填進 `public/config.js`。

publishable key 本來就是給瀏覽器用的，可以提交到 GitHub；**不要**放 service_role / secret key。

## 本機測試

ES module 不能用 `file://` 開，要用本機伺服器：

```bash
npx serve public
# 或
python -m http.server 8000 -d public
```

開兩個分頁，進同一個房間就能互傳訊息。

## 部署到 GitHub Pages

1. 把這個資料夾推到一個 GitHub repo 的 `main` 分支。
2. Repo → Settings → Pages → Source 選 **GitHub Actions**。
3. 之後每次 push 到 `main`，`.github/workflows/deploy.yml` 會自動部署 `public/`。

網址會是 `https://<帳號>.github.io/<repo>/`，房間用 `?room=名稱` 指定（只允許英數、`-`、`_`）。

## 限制

- 防濫用（每則 500 字、每 5 秒 8 則）只在前端做，擋不住刻意繞過的人。
- Supabase 免費方案：同時 200 人在線、每月 200 萬則訊息（一則訊息被 N 人收到算 N 則）；專案閒置約一週會被暫停。
