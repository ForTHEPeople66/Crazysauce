# Sauce Boss Online — backend setup

The game (`index.html`, `leaderboard.js`) reads `leaderboard-data.json` and talks to two Google Apps Script web apps:

| Part | What it does | Where it lives |
| --- | --- | --- |
| Sheet script (`backend/Code.gs`) | Accounts, scores, money log, admin gifts, error log, login codes | Spreadsheet script (bound to the leaderboard sheet) |
| Key script (`KeyServer.gs`) | Hands out the game key only to a player with a valid login code | Separate Apps Script project |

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
| Users | Name, Password, Code, Token, TokenExp, Created, LastSeen, TotalDips, BestScore, BestCash, BestLevel (password is stored as plain text; Code is the 12-character login code) |
| Access | Name, Code, CodeExp, LastSeen (one row per logged-in account) |
| Money Log | Time, Name, Change, Balance, Source, Detail |
| Admin | Id, Time, Name, Type, Item, Amount, Note, Status, Result |
| Errors | Time, Code, Detail, Name, Page, UserAgent |
| Runs | RunId, Name, Time, Mode, Score, Dips, Cash, Level |

## How the login works

The player logs in on the game's login screen with an account name and password, or creates the account there with **Create account**. `backend/Code.gs` checks the account in the `Users` tab (passwords are stored as plain text) and answers with a 12-character code made from the username (the first 12 characters of a SHA-256 hash of the lower-case name, in upper case). The same username always gives the same code. The code is saved in the `Access` tab (`Name, Code, CodeExp, LastSeen`) and in the `Code` column of the player's `Users` row, so it is visible in the sheet right after login. The code is the pass for every other request to the sheet and for the key script, and it lasts `passTtlMs` (7 days); after that the player logs in again. There is no device ID, no one-try code from the owner, and no lock.

Before the game sends the name and password, it reads the sheet script's `?ping=1` reply and looks for `login: "username-code"`. If the sheet still has an old script (no such flag), the game shows error GATE-103 and sends nothing. The **Test connection** button also reports an old sheet script.

## Deploy the sheet script

1. Open the spreadsheet, then **Extensions → Apps Script**.
2. Put `backend/Code.gs` in the project and save.
3. **Deploy → New deployment → Web app**. Execute as: **Me**. Who has access: **Anyone**. Copy the `/exec` URL.
4. Reload the spreadsheet. The **Sauce Boss** menu appears. Use **Sauce Boss → Setup tabs** once.
5. Put the `/exec` URL in `leaderboard-data.json` at `backend.url`.
6. Players log in (or create an account) on the game's login screen with a username and password. The 12-character code is made from the username and appears in the `Access` tab and in the `Users` tab next to the account. No code from the owner is needed.

## Keep the sheet private

The sheet holds login codes, sign-in tokens and player passwords. Passwords are stored as plain text in the `Users` tab because the game is private and only friends play. Do not share the sheet with "anyone with the link". In the sheet, set **Share → General access → Restricted**.

## Key script

`KeyServer.gs` is not in this repository because it holds the game key that decrypts `index.html`. It must match the key used to build `index.html`. Its checks go through the sheet script (`verify`, or a GET with `gate`) and `ping`. Point `SHEET_SCRIPT_URL` in the key script at this sheet script's `/exec` URL, then deploy a new version of the key script.

## Switching the game to the new sheet

After the sheet script is deployed and the key script points at it, update `backend.url`, `keyUrl`, `limit` and the fallback `entries` in `leaderboard-data.json`, then upload `leaderboard-data.json` with `index.html` and `leaderboard.js`.
