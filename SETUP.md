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
| Users | Name, Password, Code, Token, TokenExp, Created, LastSeen, TotalDips, BestScore, BestCash, BestLevel (password is stored as plain text; Code is the 12-character login code) |
| Access | Dev, Name, Code, CodeExp, LastSeen (one row per device login) |
| Money Log | Time, Name, Change, Balance, Source, Detail |
| Admin | Id, Time, Name, Type, Item, Amount, Note, Status, Result |
| Errors | Time, Code, Detail, Name, Page, UserAgent |
| Runs | RunId, Name, Time, Mode, Score, Dips, Cash, Level |

## How the login works

The player types a username on the game's login screen. `backend/Code.gs` makes a 12-character code from the username (the first 12 characters of a SHA-256 hash of the lower-case name, in upper case). The same username always gives the same code. The code is saved as that device's pass in the `Access` tab (`Dev, Name, Code, CodeExp, LastSeen`) and, when the player has an account, in the `Code` column of their `Users` row. The pass lasts `passTtlMs` (7 days); after that the player types the username again. There is no Device ID, no one-try code from the owner, and no lock.

Before the game sends a username, it reads the sheet script's `?ping=1` reply and looks for `login: "username-code"`. If the sheet still has an old script (no such flag), the game shows error GATE-103, sends no username, and nothing gets locked. The **Test connection** button also reports an old sheet script.

## Deploy the sheet script

1. Open the spreadsheet, then **Extensions → Apps Script**.
2. Put `backend/Code.gs` in the project and save.
3. **Deploy → New deployment → Web app**. Execute as: **Me**. Who has access: **Anyone**. Copy the `/exec` URL.
4. Reload the spreadsheet. The **Sauce Boss** menu appears. Use **Sauce Boss → Setup tabs** once.
5. Put the `/exec` URL in `leaderboard-data.json` at `backend.url`.
6. Players log in by typing their username on the game's login screen. The code is made from the username, appears in the `Access` tab, and appears in the `Users` tab next to the account. No code from the owner is needed.

## Keep the sheet private

The sheet holds device access passes, sign-in tokens and player passwords. Passwords are stored as plain text in the `Users` tab because the game is private and only friends play. Do not share the sheet with "anyone with the link". In the sheet, set **Share → General access → Restricted**.

## Key script

`KeyServer.gs` is not in this repository because it holds the game key that decrypts `index.html`. It must match the key used to build `index.html`. Its checks go through the sheet script (`verify`, or a GET with `gate` and `dev`) and `ping`. Point `SHEET_SCRIPT_URL` in the key script at this sheet script's `/exec` URL, then deploy a new version of the key script.

## Switching the game to the new sheet

After the sheet script is deployed and the key script points at it, update `backend.url`, `keyUrl`, `limit` and the fallback `entries` in `leaderboard-data.json`, then upload `leaderboard-data.json` with `index.html` and `leaderboard.js`.
