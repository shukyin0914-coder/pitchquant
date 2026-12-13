---
title: PitchQuant
emoji: ⚽
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# PitchQuant — 足球量化分析及多年歷史回測系統（支援手機 PWA + 雲端 24/7）

全端足球數據量化分析平台（**FastAPI** 後端 + **React / TypeScript / Tailwind / Recharts** 前端），結合過去 8 季歐洲五大聯賽真實賽果同莊家賠率，提供全盤口預測、價值投注（Value Bet）推薦、凱利注碼管理，以及嚴謹防未來數據洩漏嘅多年 Walk-Forward 歷史回測。

## 手機 PWA 體驗
- 手機瀏覽器打開後自動切換為 **底部導覽列（Bottom Tab Bar）**，防 iOS 點擊輸入框自動放大。
- **iPhone (Safari)**：點擊下方「分享」→「加入主畫面」，即可以全螢幕當作獨立 App 使用。
- **Android (Chrome)**：點擊右上角選單 →「安裝應用程式 / 加至主畫面」。

## 24/7 雲端部署方案（三選一）

所有雲端設定都已內置單一端口 `Dockerfile`（自動編譯前端並由 FastAPI 託管）、**帳號密碼登入保護**，以及 **首次啟動自動同步五大聯賽 8 季歷史數據**。

### 方案 A：Fly.io（推薦：香港節點 `hkg`，手機連線最快、支援持久化磁碟）
```bash
brew install flyctl
fly auth login
fly launch --copy-config --no-deploy
fly volumes create pitchquant_data --region hkg --size 1
fly secrets set AUTH_USERNAME=admin AUTH_PASSWORD=你的強密碼
fly deploy
```

### 方案 B：Railway（最簡單免 CLI，連 GitHub 2 分鐘上線）
1. 將呢個資料夾 Push 上 GitHub（Private Repo 都得）。
2. 登入 [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub Repo**（自動偵測 `Dockerfile` 同 `railway.json`）。
3. 喺 Railway 加上一個 Volume 掛載到 `/data`。
4. 喺 **Variables** 設定：
   - `PITCHQUANT_DB_PATH=/data/pitchquant.db`
   - `AUTO_SYNC_ON_EMPTY=true`
   - `AUTH_ENABLED=true`
   - `AUTH_USERNAME=admin`
   - `AUTH_PASSWORD=你的強密碼`
5. 喺 **Settings → Networking** 按 **Generate Domain**，即刻獲得專屬 HTTPS 手機網址！

### 方案 C：Render（內置 `render.yaml` Blueprint）
1. Push 上 GitHub。
2. 登入 [render.com](https://render.com) → **New** → **Blueprint** → 選擇你的 Repo，自動讀取 `render.yaml` 並建立新加坡節點 24/7 服務＋持久化磁碟（記住喺 Environment 頁查看自動生成或自行修改 `AUTH_PASSWORD`）。

## 本機開發啟動
```bash
./start.sh
```
- 本機網頁：`http://localhost:5173`（或直接用單一伺服器 `http://127.0.0.1:8000`）
- API 文件：`http://127.0.0.1:8000/docs`
