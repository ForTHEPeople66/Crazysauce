/**
 * Sauce Boss Online - key script sample (Google Apps Script web app).
 * Protocol version 3: the key script checks only the 12-character login code from the sheet script.
 * There is no device id.
 *
 * The game (index.html) calls this script with GET:
 *   ?gate=CODE&t=..   CODE is the 12-character login code the sheet script gave on account login.
 *     {ok:true, key:'<64 hex>'}        the sheet script says the code is a live login code
 *     {ok:false, reason:'gate'}        wrong code or the code ran out; the game asks for the account login again
 *     {ok:false, reason:'closed'}      GAME_OPEN is false
 *     {ok:false, reason:'setup'}       SHEET_SCRIPT_URL is still the placeholder
 *     {ok:false, reason:'down', detail:'..'}  the sheet script gave no usable answer
 *   ?t=..  or  ?ping=1  (no gate: "Test connection" and the ping)
 *     {ok:true, version:3, open:true}
 * Extra parameters (for example dev from an older game file) are ignored.
 *
 * This file is a SAMPLE and holds NO real game key. To make the school key script match it:
 *   1. Open the school Apps Script project of the key script.
 *   2. Keep your real key there, and put the same 64 hex characters in GAME_KEY below.
 *      Do not put the real key in GitHub.
 *   3. Put the sheet script /exec URL (backend/Code.gs, version 21 or newer) in SHEET_SCRIPT_URL.
 *   4. Use the checks below (doGet, verifyCode_, ready_, json_) and check that the reply names and
 *      reasons are the same as the list above. The check sends only {action:'verify', gate} to the
 *      sheet script, so no device id goes to the sheet script either.
 *   5. Save, then Deploy > Manage deployments > Edit > Version: New version > Deploy.
 */

var VERSION = 3;
var GAME_OPEN = true;
var SHEET_SCRIPT_URL = 'PASTE_THE_SHEET_SCRIPT_URL_HERE';
var GAME_KEY = 'PASTE_THE_64_CHARACTER_GAME_KEY_HERE'; /* 64 hex characters (0-9, a-f); must match index.html */

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var gate = String(p.gate == null ? '' : p.gate).trim();

    /* No code: status only. Used by "Test connection" and by the ping. */
    if (!gate) return json_({ ok: true, version: VERSION, open: GAME_OPEN !== false });
    if (GAME_OPEN === false) return json_({ ok: false, reason: 'closed' });
    if (!sheetUrlSet_()) return json_({ ok: false, reason: 'setup' });
    if (!keySet_()) return json_({ ok: false, reason: 'down', detail: 'GAME_KEY in the key script is not a 64-character hex key. Copy the key from the school key script.' });

    var check = verifyCode_(gate);
    if (check.reason) return json_(check);
    if (!check.ok) return json_({ ok: false, reason: 'gate' });
    return json_({ ok: true, key: GAME_KEY });
  } catch (err) {
    return json_({ ok: false, reason: 'down', detail: String(err && err.message || err).slice(0, 120) });
  }
}

/* Asks the sheet script if the code is a live login code. Only the 12-character code is sent.
   The sheet script answers {ok:true, version:..} or {ok:false, reason:'gate'}. */
function verifyCode_(gate) {
  var r;
  try {
    r = UrlFetchApp.fetch(SHEET_SCRIPT_URL, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ action: 'verify', gate: gate }),
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ok: false, reason: 'down', detail: 'Could not reach the sheet script: ' + String(err && err.message || err).slice(0, 100) };
  }
  var text = r.getContentText();
  var j = null;
  try { j = JSON.parse(text); } catch (x) {}
  if (!j || typeof j !== 'object') {
    return { ok: false, reason: 'down', detail: 'The sheet script sent a web page, not data. Use the /exec URL and deploy it with Who has access: Anyone.' };
  }
  if (j.ok === true) return { ok: true };
  if (j.reason === 'gate') return { ok: false, reason: 'gate' };
  return { ok: false, reason: 'down', detail: 'The sheet script answered: ' + text.slice(0, 100) };
}

function sheetUrlSet_() {
  return !!SHEET_SCRIPT_URL && SHEET_SCRIPT_URL.indexOf('https://') === 0 && SHEET_SCRIPT_URL.indexOf('PASTE_') < 0;
}

function keySet_() {
  return /^[0-9a-f]{64}$/i.test(GAME_KEY);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
