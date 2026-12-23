# Sauce Boss Online — backend setup

The game (`index.html`, `leaderboard.js`) reads `leaderboard-data.json` and talks to two Google Apps Script web apps:

| Part | What it does | Where it lives |
| --- | --- | --- |
| Sheet script (`backend/Code.gs`) | Accounts, scores, money log, admin gifts, error log, access passes | Spreadsheet script (bound to the leaderboard sheet) |
| Key script (`KeyServer.gs`) | Hands out the game key only to a device with a valid access pass | Separate Apps Script project |

The live game currently uses the original school-account deployment (`backend.url` and `keyUrl` in `leaderboard-data.json`). The connected spreadsheet **Sauce Boss Online — Leaderboard** (`1VsRfxEZfyqjrzxpNnFDBBJTzs329weKpSwqYn8mWcxM`) is already filled with the matching tabs and headers.

## Spreadsheet tabs

| Tab | Columns |
| --- | --- |
| Setup | Notes and setup steps |
| Config | Key, Value, Note (`limit`, `nameMaxLength`, `passTtlMs`, `codeTtlMs`, `lockMs`, `version`) |
| Normal | Name, Score, Dips, Cash, Level, Mode, Updated |
| Infinite | Name, Score, Dips, Cash, Level, Mode, Updated |
| Dips | Name, Score, Dips, Cash, Level, Mode, Updated (rebuilt from Normal + Infinite) |
| Cash | Name, Score, Dips, Cash, Level, Mode, Updated (rebuilt from Normal + Infinite) |
| Users | Name, Password, Token, TokenExp, Created, LastSeen, TotalDips, BestScore, BestCash, BestLevel (passwords are stored as plain text) |
| Access | Dev, CodeUser, CodePass, CodeExp, LockUntil, PassToken, PassExp, LastSeen |
| Money Log | Time, Name, Change, Balance, Source, Detail |
| Admin | Id, Time, Name, Type, Item, Amount, Note, Status, Result |
| Errors | Time, Code, Detail, Name, Page, UserAgent |
| Runs | RunId, Name, Time, Mode, Score, Dips, Cash, Level |

## Deploy the sheet script

1. Open the spreadsheet, then **Extensions → Apps Script**.
2. Put `backend/Code.gs` in the project and save.
3. **Deploy → New deployment → Web app**. Execute as: **Me**. Who has access: **Anyone**. Copy the `/exec` URL.
4. Reload the spreadsheet. The **Sauce Boss** menu appears. Use **Sauce Boss → Setup tabs** once.
5. Put the `/exec` URL in `leaderboard-data.json` at `backend.url`.
6. To let a player in: **Sauce Boss → Show access code…**, type the 4-4 Device ID from the player's screen. Give them the username and password shown. The code is valid for 90 seconds; a wrong code locks the device for 10 minutes; a correct code gives that device a one-week pass.

## Keep the sheet private

The sheet holds device access passes, sign-in tokens and player passwords. Passwords are stored as plain text in the `Users` tab because the game is private and only friends play. Do not share the sheet with "anyone with the link". In the sheet, set **Share → General access → Restricted**.

## Key script

`KeyServer.gs` is not in this repository because it holds the game key that decrypts `index.html`. It must match the key used to build `index.html`. Its checks go through the sheet script actions `verify` (device pass) and `ping`.

## Switching the game to the new sheet

After the sheet script is deployed and the key script points at it, update `backend.url`, `keyUrl`, `limit` and the fallback `entries` in `leaderboard-data.json`, then upload `leaderboard-data.json` with `index.html` and `leaderboard.js`.
