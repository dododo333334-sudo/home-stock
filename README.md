# home-stock

## 補貨通知（Telegram + Google 日曆）

Apps Script 每天 8:55（Asia/Taipei）執行 `checkLowStock`：數量低於或等於補貨門檻的用品，只通知一次——傳一則 Telegram 訊息，並在名為「家庭」的日曆建立當週週六 09:00–09:30 的提醒「補貨：品項」（跳出通知；同一週多項合併成一個事件，偵測日若是週日就排下一個週六）。補貨回到門檻以上就重置，之後再低於才會再通知。

- Telegram token 與聊天室 ID 存在 Apps Script 的「指令碼屬性」（`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`），不放在程式碼裡。
- 第一次在 Apps Script 編輯器執行 `setupNotify`：授權、安裝每日觸發條件（重複執行不會重複安裝）、傳測試訊息。
