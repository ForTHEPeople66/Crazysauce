/**
 * Sauce Boss Online - sheet script (Google Apps Script web app).
 * Protocol version 21: the same version that leaderboard.js checks in "Test connection".
 *
 * This file is the script behind the "Sauce Boss Online — Leaderboard" spreadsheet.
 * It is stateless: all data lives in the tabs of the bound spreadsheet:
 *   Config     limit, nameMaxLength, passTtlMs, codeTtlMs, lockMs
 *   Normal     Name, Score, Dips, Cash, Level, Mode, Updated   (best run per player, Normal mode)
 *   Infinite   Name, Score, Dips, Cash, Level, Mode, Updated   (best run per player, Infinite mode)
 *   Dips       Name, Score, Dips, Cash, Level, Mode, Updated   (derived from Normal + Infinite)
 *   Cash       Name, Score, Dips, Cash, Level, Mode, Updated   (derived from Normal + Infinite)
 *   Users      Name, Password, Code, Token, TokenExp, Created, LastSeen, TotalDips, BestScore, BestCash, BestLevel   (password stored as plain text)
 *   Access     Dev, Name, Code, CodeExp, LastSeen
 *   Money Log  Time, Name, Change, Balance, Source, Detail
 *   Admin      Id, Time, Name, Type, Item, Amount, Note, Status, Result
 *   Errors     Time, Code, Detail, Name, Page, UserAgent
 *   Runs       RunId, Name, Time, Mode, Score, Dips, Cash, Level
 *
 * Deploy: Extensions > Apps Script > paste this file > Save > Deploy > New deployment >
 * Web app > Execute as: Me > Who has access: Anyone > copy the /exec URL into
 * leaderboard-data.json (backend.url).
 *
 * Actions used by leaderboard.js:
 *   GET  ?ping=1                         -> {ok, version, pong, login:'username-code'}  (the login flag lets the game spot an old sheet script)
 *   GET  ?all=1&spec=..&limit=..&gate=..&dev=.. -> {ok, version, boards:{id:[row]}}
 *   POST {action:'gate', dev, name}             -> {ok, token, code, name, ttl}  (12-character code made from the username)
 *   POST {action:'register', name, password}    -> {ok, name, token}
 *   POST {action:'login', name, password}       -> {ok, name, token}
 *   POST {action:'stage', name, token, mode}    -> {ok, ticket}
 *   POST {action:'commit', ticket, name, runId, mode, score, dips, cash, level}
 *   POST {action:'submit', name, token, runId, mode, score, dips, cash, level}
 *   POST {action:'ledger', name, token, rows:[{t,d,b,s,x}]}
 *   POST {action:'grants', name, token}         -> {ok, grants:[{id,type,kind,item,amount,note}]}
 *   POST {action:'ack', name, token, results:[{id,ok,msg}]}
 *   POST {action:'log', code, detail, name, page, ua}
 *   POST {action:'verify', dev, gate}           -> used by KeyServer.gs to check a login code
 *   GET  ?gate=..&dev=..                        -> the same check, for key scripts that use GET
 * Every action except 'gate' must carry the login code (gate) and the device id (dev).
 *
 * Login: the player types a username. The script makes a 12-character code from the username
 * (the same name always gives the same code), saves it as the pass for that device in the Access
 * tab, and saves it in the Code column of the player's Users row when an account exists.
 */

var VERSION = 21;
var TAB = {
  CONFIG: 'Config', USERS: 'Users', ACCESS: 'Access', MONEY: 'Money Log',
  ADMIN: 'Admin', ERRORS: 'Errors', RUNS: 'Runs'
};
var BOARDS = {
  normal: { tab: 'Normal', sortBy: 'score', mode: 'normal' },
  infinite: { tab: 'Infinite', sortBy: 'score', mode: 'infinite' },
  dips: { tab: 'Dips', sortBy: 'dips', mode: null },
  cash: { tab: 'Cash', sortBy: 'cash', mode: null }
};
var HEADERS = {
  'Config': ['Key', 'Value', 'Note'],
  'Normal': ['Name', 'Score', 'Dips', 'Cash', 'Level', 'Mode', 'Updated'],
  'Infinite': ['Name', 'Score', 'Dips', 'Cash', 'Level', 'Mode', 'Updated'],
  'Dips': ['Name', 'Score', 'Dips', 'Cash', 'Level', 'Mode', 'Updated'],
  'Cash': ['Name', 'Score', 'Dips', 'Cash', 'Level', 'Mode', 'Updated'],
  'Users': ['Name', 'Password', 'Code', 'Token', 'TokenExp', 'Created', 'LastSeen', 'TotalDips', 'BestScore', 'BestCash', 'BestLevel'],
  'Access': ['Dev', 'Name', 'Code', 'CodeExp', 'LastSeen'],
  'Money Log': ['Time', 'Name', 'Change', 'Balance', 'Source', 'Detail'],
  'Admin': ['Id', 'Time', 'Name', 'Type', 'Item', 'Amount', 'Note', 'Status', 'Result'],
  'Errors': ['Time', 'Code', 'Detail', 'Name', 'Page', 'UserAgent'],
  'Runs': ['RunId', 'Name', 'Time', 'Mode', 'Score', 'Dips', 'Cash', 'Level']
};
var DEFAULTS = { limit: 20, nameMaxLength: 12, passTtlMs: 604800000, codeTtlMs: 90000, lockMs: 600000 };

/* ---------- spreadsheet helpers ---------- */

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(name) {
  var s = ss_().getSheetByName(name);
  if (!s) throw new Error('Missing tab: ' + name + '. Run Sauce Boss > Setup tabs.');
  return s;
}

function values_(name) {
  return sheet_(name).getDataRange().getValues();
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function now_() { return Date.now(); }

function str_(v) { return String(v == null ? '' : v); }

function num_(v) {
  v = Number(v);
  return isFinite(v) ? v : 0;
}

function int_(v) {
  return Math.max(0, Math.floor(num_(v)));
}

function lock_() {
  var l = LockService.getScriptLock();
  l.waitLock(20000);
  return l;
}

/* ---------- tabs and menu ---------- */

function ensureTabs() {
  var book = ss_();
  Object.keys(HEADERS).forEach(function (name) {
    var s = book.getSheetByName(name);
    if (!s) s = book.insertSheet(name);
    var head = HEADERS[name];
    var cur = s.getRange(1, 1, 1, head.length).getValues()[0];
    var same = cur.join('\u0001') === head.join('\u0001');
    if (!same) {
      s.getRange(1, 1, 1, head.length).setValues([head]);
      var extra = s.getLastColumn() - head.length;
      if (extra > 0) s.getRange(1, head.length + 1, 1, extra).clearContent();
    }
  });
  var cfg = book.getSheetByName(TAB.CONFIG);
  if (cfg.getLastRow() < 2) {
    cfg.getRange(2, 1, 5, 3).setValues([
      ['limit', DEFAULTS.limit, 'Rows shown on each leaderboard tab'],
      ['nameMaxLength', DEFAULTS.nameMaxLength, 'Maximum username length'],
      ['passTtlMs', DEFAULTS.passTtlMs, 'How long an access pass lasts (7 days)'],
      ['codeTtlMs', DEFAULTS.codeTtlMs, 'Access code lifetime (90 seconds)'],
      ['lockMs', DEFAULTS.lockMs, 'Lock time after a wrong code (10 minutes)']
    ]);
  }
}

function setupTabs() {
  ensureTabs();
  SpreadsheetApp.getActive().toast('Sauce Boss tabs are ready.', 'Sauce Boss', 4);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Sauce Boss')
    .addItem('Setup tabs', 'setupTabs')
    .addToUi();
}

/* ---------- config ---------- */

function config_() {
  var out = { limit: DEFAULTS.limit, nameMaxLength: DEFAULTS.nameMaxLength, passTtlMs: DEFAULTS.passTtlMs, codeTtlMs: DEFAULTS.codeTtlMs, lockMs: DEFAULTS.lockMs };
  var v = values_(TAB.CONFIG);
  for (var i = 1; i < v.length; i++) {
    var k = str_(v[i][0]).trim();
    if (k && out.hasOwnProperty(k)) {
      var n = num_(v[i][1]);
      if (n > 0) out[k] = n;
    }
  }
  return out;
}

/* ---------- random and login codes ---------- */

function hex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function sha256_(text) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

/* The login code: 12 characters made from the username. The same name always gives the same code. */
function userCode_(name) {
  return sha256_('sauceboss login code:' + str_(name).trim().toLowerCase()).slice(0, 12).toUpperCase();
}

function rnd_(len) {
  var a = 'abcdefghijklmnopqrstuvwxyz0123456789', o = '';
  for (var i = 0; i < len; i++) o += a.charAt(Math.floor(Math.random() * a.length));
  return o;
}

/* ---------- access: device login codes ---------- */

function findAccess_(dev) {
  var v = values_(TAB.ACCESS), d = str_(dev).trim();
  for (var i = 1; i < v.length; i++) {
    if (str_(v[i][0]).trim() === d) return { row: i + 1, data: v[i] };
  }
  return null;
}

function newAccessRow_(dev) {
  var s = sheet_(TAB.ACCESS);
  var blank = ['', '', '', 0, 0];
  blank[0] = str_(dev).trim();
  s.appendRow(blank);
  return findAccess_(dev);
}

function writeAccess_(row, data) {
  sheet_(TAB.ACCESS).getRange(row, 1, 1, 5).setValues([[data[0], data[1] || '', data[2] || '', data[3] || 0, data[4] || 0]]);
}

function gatePass_(dev, gate) {
  if (!dev || !gate) return null;
  var a = findAccess_(dev);
  if (!a) return null;
  var d = a.data;
  if (str_(d[2]) !== str_(gate)) return null;
  if (num_(d[3]) <= now_()) return null;
  return a;
}

/* The login: username -> 12-character code. Saves the code for this device (Access tab) and on the account row (Users tab). */
function loginCode_(dev, rawName, cfg) {
  var cn = cleanName_(rawName, cfg.nameMaxLength);
  if (cn.err) return { err: cn.err };
  var code = userCode_(cn.name);
  var now = now_();
  var a = findAccess_(dev);
  if (!a) a = newAccessRow_(dev);
  writeAccess_(a.row, [a.data[0], cn.name, code, now + cfg.passTtlMs, now]);
  var u = findUser_(cn.name);
  if (u && str_(u.data[2]) !== code) {
    u.data[2] = code;
    writeUser_(u.row, u.data);
  }
  return { name: cn.name, code: code };
}

/* ---------- users ---------- */

function cleanName_(name, max) {
  name = str_(name).replace(/\s+/g, ' ').trim();
  if (!name) return { err: 'Enter a username.' };
  if (name.length > max) return { err: 'Use at most ' + max + ' characters.' };
  return { name: name };
}

function findUser_(name) {
  var v = values_(TAB.USERS), low = str_(name).trim().toLowerCase();
  for (var i = 1; i < v.length; i++) {
    if (str_(v[i][0]).trim().toLowerCase() === low) return { row: i + 1, data: v[i] };
  }
  return null;
}

function authUser_(name, token) {
  if (!name || !token) return null;
  var u = findUser_(name);
  if (!u) return null;
  var d = u.data;
  if (str_(d[3]) !== str_(token)) return null;
  if (num_(d[4]) <= now_()) return null;
  return u;
}

function writeUser_(row, d) {
  sheet_(TAB.USERS).getRange(row, 1, 1, 11).setValues([[
    d[0], d[1], d[2], d[3], d[4] || 0, d[5] || 0, d[6] || 0,
    d[7] || 0, d[8] || 0, d[9] || 0, d[10] || 1
  ]]);
}

/* ---------- leaderboard tabs ---------- */

function parseBoardRow_(r) {
  return {
    name: str_(r[0]).trim(),
    score: int_(r[1]), dips: int_(r[2]), cash: int_(r[3]), level: Math.max(1, int_(r[4]) || 1),
    mode: str_(r[5]) === 'infinite' ? 'infinite' : 'normal',
    updated: r[6] || ''
  };
}

function readBoard_(tab) {
  var v = values_(tab), out = [];
  for (var i = 1; i < v.length; i++) {
    if (!str_(v[i][0]).trim()) continue;
    out.push(parseBoardRow_(v[i]));
  }
  return out;
}

/* Add or improve one player's row on the Normal or Infinite tab. */
function upsertModeBoard_(boardId, name, run) {
  var tab = BOARDS[boardId].tab;
  var s = sheet_(tab);
  var v = s.getDataRange().getValues();
  var low = name.toLowerCase(), row = 0, old = null;
  for (var i = 1; i < v.length; i++) {
    if (str_(v[i][0]).trim().toLowerCase() === low) { row = i + 1; old = parseBoardRow_(v[i]); break; }
  }
  var merged = {
    name: old ? old.name : name,
    score: Math.max(old ? old.score : 0, run.score),
    dips: Math.max(old ? old.dips : 0, run.dips),
    cash: Math.max(old ? old.cash : 0, run.cash),
    level: Math.max(old ? old.level : 1, run.level),
    mode: BOARDS[boardId].mode,
    updated: new Date(now_()).toISOString()
  };
  var out = [merged.name, merged.score, merged.dips, merged.cash, merged.level, merged.mode, merged.updated];
  if (row) s.getRange(row, 1, 1, 7).setValues([out]);
  else s.appendRow(out);
}

/* Dips and Cash show every player across both modes: rebuild them from Normal + Infinite. */
function rebuildCombined_() {
  var both = readBoard_('Normal').concat(readBoard_('Infinite'));
  ['dips', 'cash'].forEach(function (boardId) {
    var b = BOARDS[boardId];
    var by = {};
    both.forEach(function (r) {
      var k = r.name.toLowerCase();
      if (!k) return;
      var cur = by[k];
      if (!cur) { by[k] = { name: r.name, score: r.score, dips: r.dips, cash: r.cash, level: r.level, mode: r.mode, updated: r.updated, _best: r[b.sortBy] }; return; }
      if (r[b.sortBy] > cur._best) { cur._best = r[b.sortBy]; cur.mode = r.mode; }
      cur.name = r.name;
      cur.score = Math.max(cur.score, r.score);
      cur.dips = Math.max(cur.dips, r.dips);
      cur.cash = Math.max(cur.cash, r.cash);
      cur.level = Math.max(cur.level, r.level);
      if (r.updated > cur.updated) cur.updated = r.updated;
    });
    var rows = Object.keys(by).map(function (k) { return by[k]; });
    rows.sort(function (a, c) { return c[b.sortBy] - a[b.sortBy]; });
    var s = sheet_(b.tab);
    var last = s.getLastRow();
    if (last > 1) s.getRange(2, 1, last - 1, 7).clearContent();
    if (!rows.length) return;
    s.getRange(2, 1, rows.length, 7).setValues(rows.map(function (r) {
      return [r.name, r.score, r.dips, r.cash, r.level, r.mode, r.updated];
    }));
  });
}

/* ---------- score submit ---------- */

function submitRun_(user, body) {
  var cfg = config_();
  var name = user.data[0];
  var runId = str_(body.runId).trim();
  if (!runId) runId = rnd_(24);
  var mode = str_(body.mode) === 'infinite' ? 'infinite' : 'normal';
  var run = {
    runId: runId, name: name, time: new Date(now_()).toISOString(), mode: mode,
    score: int_(body.score), dips: int_(body.dips), cash: int_(body.cash),
    level: Math.max(1, Math.min(1000000, int_(body.level) || 1))
  };

  var runs = sheet_(TAB.RUNS);
  var rv = runs.getDataRange().getValues();
  for (var i = 1; i < rv.length; i++) {
    if (str_(rv[i][0]) === runId) return { ok: true, duplicate: true }; /* same run posted twice: ignore */
  }
  runs.appendRow([run.runId, run.name, run.time, run.mode, run.score, run.dips, run.cash, run.level]);

  upsertModeBoard_(run.mode, name, run);
  rebuildCombined_();

  var u = findUser_(name);
  if (u) {
    var d = u.data;
    d[6] = now_();
    d[7] = int_(d[7]) + run.dips;
    d[8] = Math.max(int_(d[8]), run.score);
    d[9] = Math.max(int_(d[9]), run.cash);
    d[10] = Math.max(int_(d[10]) || 1, run.level);
    writeUser_(u.row, d);
  }
  return { ok: true };
}

/* ---------- request handlers ---------- */

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (!p.all) {
      /* The key script checks a login code (some key scripts use GET). */
      if (p.gate && p.dev) return gatePass_(p.dev, p.gate) ? json_({ ok: true, version: VERSION }) : json_({ ok: false, reason: 'gate' });
      return json_({ ok: true, version: VERSION, pong: true, login: 'username-code' });
    }
    if (!gatePass_(p.dev, p.gate)) return json_({ ok: false, reason: 'gate' });

    var cfg = config_();
    var limit = Math.max(1, Math.min(100, int_(p.limit) || cfg.limit));
    var spec = str_(p.spec).split(';');
    var boards = {};
    var want = {};
    spec.forEach(function (part) {
      var bits = str_(part).split(',');
      var id = bits[0].trim();
      if (BOARDS[id]) want[id] = bits[1] || BOARDS[id].sortBy;
    });

    Object.keys(want).forEach(function (id) {
      var b = BOARDS[id], sortBy = want[id];
      if (['score', 'dips', 'cash'].indexOf(sortBy) < 0) sortBy = b.sortBy;
      var rows = readBoard_(b.tab).map(function (r) {
        return { name: r.name, mode: r.mode, score: r.score, dips: r.dips, cash: r.cash, level: r.level };
      });
      rows.sort(function (a, c) { return (c[sortBy] || 0) - (a[sortBy] || 0); });
      boards[id] = rows.slice(0, limit);
    });

    var a = findAccess_(p.dev);
    if (a) {
      var d = a.data;
      d[4] = now_();
      writeAccess_(a.row, d);
    }
    return json_({ ok: true, version: VERSION, boards: boards });
  } catch (err) {
    return json_({ ok: false, reason: 'bad-reply', raw: String(err && err.message || err).slice(0, 160) });
  }
}

function doPost(e) {
  try {
    var body = {};
    try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return json_({ ok: false, reason: 'bad request' }); }
    if (!body || typeof body !== 'object') return json_({ ok: false, reason: 'bad request' });

    var action = str_(body.action);
    var cfg = config_();

    /* The login is the only action without a code. A username becomes a 12-character code and a device pass. */
    if (action === 'gate') {
      var l = lock_();
      try {
        var dev = str_(body.dev).trim();
        if (dev.length < 8) return json_({ ok: false, reason: 'bad request' });
        var out = loginCode_(dev, body.name != null ? body.name : body.user, cfg);
        if (out.err) return json_({ ok: false, reason: out.err });
        return json_({ ok: true, token: out.code, code: out.code, name: out.name, ttl: cfg.passTtlMs });
      } finally { l.releaseLock(); }
    }

    /* KeyServer.gs asks whether a login code is still valid. */
    if (action === 'verify') {
      return gatePass_(body.dev, body.gate) ? json_({ ok: true, version: VERSION }) : json_({ ok: false, reason: 'gate' });
    }

    /* Everything else needs a valid pass for this device. */
    if (!gatePass_(body.dev, body.gate)) return json_({ ok: false, reason: 'gate' });

    if (action === 'log') {
      sheet_(TAB.ERRORS).appendRow([
        new Date(now_()).toISOString(), str_(body.code).slice(0, 20), str_(body.detail).slice(0, 300),
        str_(body.name).slice(0, 40), str_(body.page).slice(0, 100), str_(body.ua).slice(0, 200)
      ]);
      return json_({ ok: true });
    }

    if (action === 'register' || action === 'login') {
      var l2 = lock_();
      try {
        var cn = cleanName_(body.name, cfg.nameMaxLength);
        if (cn.err) return json_({ ok: false, reason: cn.err });
        var password = str_(body.password);
        if (!password) return json_({ ok: false, reason: 'Enter a password.' });
        if (password.length > 64) return json_({ ok: false, reason: 'Use at most 64 characters in the password.' });
        var existing = findUser_(cn.name);
        var now2 = now_();
        if (action === 'register') {
          if (existing) return json_({ ok: false, reason: 'That name is taken. Log in instead.' });
          var token2 = rnd_(32);
          /* Password is stored as plain text: the sheet is private and only friends play. */
          sheet_(TAB.USERS).appendRow([cn.name, password, userCode_(cn.name), token2, now2 + 30 * 86400000, now2, now2, 0, 0, 0, 1]);
          return json_({ ok: true, name: cn.name, token: token2 });
        }
        if (!existing) return json_({ ok: false, reason: 'Wrong username or password.' });
        var ud = existing.data;
        if (str_(ud[1]) !== password) return json_({ ok: false, reason: 'Wrong username or password.' });
        var token3 = rnd_(32);
        ud[2] = userCode_(ud[0]); ud[3] = token3; ud[4] = now2 + 30 * 86400000; ud[6] = now2;
        writeUser_(existing.row, ud);
        return json_({ ok: true, name: ud[0], token: token3 });
      } finally { l2.releaseLock(); }
    }

    if (action === 'stage') {
      var su = authUser_(body.name, body.token);
      if (!su) return json_({ ok: false, reason: 'auth' });
      var ticket = rnd_(32);
      CacheService.getScriptCache().put('sb_ticket_' + ticket, JSON.stringify({ name: su.data[0], mode: str_(body.mode) === 'infinite' ? 'infinite' : 'normal' }), 600);
      return json_({ ok: true, ticket: ticket });
    }

    if (action === 'commit') {
      var cache = CacheService.getScriptCache();
      var tkey = 'sb_ticket_' + str_(body.ticket);
      var raw = cache.get(tkey);
      if (!raw) return json_({ ok: false, reason: 'ticket' });
      var info;
      try { info = JSON.parse(raw); } catch (x) { info = null; }
      cache.remove(tkey);
      if (!info || str_(info.name).toLowerCase() !== str_(body.name).trim().toLowerCase()) return json_({ ok: false, reason: 'ticket' });
      var cu = authUser_(info.name, body.token); /* commit may carry a token; without one, use the staged user */
      if (!body.token) cu = findUser_(info.name);
      if (!cu) return json_({ ok: false, reason: 'auth' });
      var l3 = lock_();
      try { return json_(submitRun_(cu, body)); } finally { l3.releaseLock(); }
    }

    if (action === 'submit') {
      var mu = authUser_(body.name, body.token);
      if (!mu) return json_({ ok: false, reason: 'auth' });
      var l4 = lock_();
      try { return json_(submitRun_(mu, body)); } finally { l4.releaseLock(); }
    }

    if (action === 'ledger') {
      var lu = authUser_(body.name, body.token);
      if (!lu) return json_({ ok: false, reason: 'auth' });
      var rows = Array.isArray(body.rows) ? body.rows.slice(0, 50) : [];
      if (!rows.length) return json_({ ok: true, count: 0 });
      var out = rows.map(function (r) {
        r = r || {};
        return [str_(r.t).slice(0, 40), lu.data[0], num_(r.d), num_(r.b), str_(r.s).slice(0, 30), str_(r.x).slice(0, 80)];
      });
      var ls = sheet_(TAB.MONEY);
      ls.getRange(ls.getLastRow() + 1, 1, out.length, 6).setValues(out);
      return json_({ ok: true, count: out.length });
    }

    if (action === 'grants') {
      var gu = authUser_(body.name, body.token);
      if (!gu) return json_({ ok: false, reason: 'auth' });
      var low = str_(gu.data[0]).trim().toLowerCase();
      var av = values_(TAB.ADMIN), grants = [];
      for (var gi = 1; gi < av.length; gi++) {
        var g = av[gi];
        if (str_(g[2]).trim().toLowerCase() !== low) continue;
        var status = str_(g[7]).trim().toLowerCase();
        if (status && status !== 'pending') continue;
        grants.push({
          id: str_(g[0]) || ('row' + (gi + 1)),
          type: str_(g[3]), kind: str_(g[3]), item: str_(g[4]),
          amount: num_(g[5]), note: str_(g[6])
        });
      }
      return json_({ ok: true, grants: grants });
    }

    if (action === 'ack') {
      var ku = authUser_(body.name, body.token);
      if (!ku) return json_({ ok: false, reason: 'auth' });
      var results = Array.isArray(body.results) ? body.results : [];
      var as = sheet_(TAB.ADMIN), av2 = as.getDataRange().getValues();
      var byId = {}, byRow = {};
      for (var ai = 1; ai < av2.length; ai++) {
        var id = str_(av2[ai][0]).trim();
        if (id) byId[id] = ai + 1;
        byRow['row' + (ai + 1)] = ai + 1;
      }
      results.forEach(function (r) {
        r = r || {};
        var row = byId[str_(r.id).trim()] || byRow[str_(r.id).trim()];
        if (!row) return;
        as.getRange(row, 8, 1, 2).setValues([[r.ok ? 'done' : 'failed', str_(r.msg || '').slice(0, 80)]]);
      });
      return json_({ ok: true });
    }

    return json_({ ok: false, reason: 'bad request' });
  } catch (err) {
    return json_({ ok: false, reason: 'server error', raw: String(err && err.message || err).slice(0, 160) });
  }
}
