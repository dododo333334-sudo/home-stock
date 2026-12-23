# home-stock 協作規範

先讀 [README](README.md)，保留原有專案規範。讓品名、數量與補貨門檻容易對照。沿用 css/app.css 與 js/ 的分工，保留同步邏輯及通知規則，避免測試觸發正式 Telegram 和日曆通知。

## UI 設計

- 進行 UI 設計前，主動查閱 [UI 設計參考](UI_REFERENCES.md) 中的 Motion Primitives、Animate UI、Aceternity UI、Cult UI 和 React Bits。依本次操作情境挑選合適模式，簡述取捨。外站無法存取時，依本地摘要和 Skills 評估並註明限制。
- 必須閱讀並使用 [UI/UX Pro Max](.agents/skills/ui-ux-pro-max/SKILL.md) 和 [Frontend Design](.agents/skills/frontend-design/SKILL.md)。若未自動載入，直接開啟兩份文件。以使用者需求和專案規範為準。
- 沿用現有原生前端架構。檢查手機、桌面、鍵盤焦點及減少動態偏好。

提交前在根目錄執行 `bash scripts/check.sh` 與 `git diff --check`。
