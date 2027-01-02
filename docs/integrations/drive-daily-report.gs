/**
 * Diwakar Connect: posts the Sites Daily Performance Report by itself.
 *
 * The O&M team keeps one Google Sheet a month ("Sites DC Load Dec 2026") in the Drive folder
 * below, in "2026 Generation Data", "2027 Generation Data"... Its "Daily Report" tab gets a new
 * report every morning. Every 10 minutes this script looks there and posts a new day's report in
 * the Connect channel as a table in the sheet's colours, with Snapshot, Excel, PDF and a link to the sheet. A day is
 * posted once. The sheets are only read, never changed.
 *
 * Setup (once): Project Settings -> Script Properties -> add
 *     CONNECT_URL     the webhook address from Connect
 *     CONNECT_SECRET  its secret
 * then run  setup  and allow access. The log lists what it found.
 * To post the newest report that is already there, run  postLatest  (again: updates the same post).
 * To post the reports of the last 7 days, run  postLastWeek.
 */

// The folder's id from its link.
var FOLDERS = ['1hqk-dvVlnC-fNtpyIlaSyhrmu8muxTS-'];
var TAB = 'Daily Report';
var TITLE = 'Sites Daily Performance Report';
var HEADING = 'Solar Daily Generation Performance Report';
var ZONE = 'Asia/Kolkata';
// A report with a site at 0 waits for the team to fill it, until this time on the next day.
var WAIT_UNTIL = '11:30';

var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
var LAST_DAYS = 14;               // older reports are never posted
var TOP_ROWS = 400;               // the newest reports are at the top of the tab
// The sheet's colour bands, by daily yield (kWh/kWp, not rounded).
var BANDS = [
  { tone: 'good', label: 'GREEN', title: 'Good performance', range: '2.00 or higher', from: 2 },
  { tone: 'warn', label: 'YELLOW', title: 'Needs monitoring', range: '1.00 to < 2.00', from: 1 },
  { tone: 'bad', label: 'RED', title: 'Critical - Immediate action', range: '< 1.00', from: -Infinity }
];

/** Run once by hand: checks everything, starts the timer. Reports already there are not posted. */
function setup() {
  settings_();
  var reports = showFolder();
  firstTime_(reports);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(10).create();
  console.log('The timer is on. A new report is posted within about 20 minutes. Run postLatest to post the newest one now.');
}

/** The timer: posts the reports that are new and finished, oldest first. */
function run() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var to = settings_();
    var props = PropertiesService.getScriptProperties();
    var reports = reports_();
    if (firstTime_(reports)) return;
    var done = JSON.parse(props.getProperty('POSTED_DAYS'));
    var before = JSON.parse(props.getProperty('SEEN') || '{}'), seen = {};
    var oldest = day_(Date.now() - LAST_DAYS * 86400000), failed = 0;
    reports.reverse().forEach(function (r) {
      if (r.day < oldest || done.indexOf(r.day) >= 0) return;
      seen[r.day] = r.print;
      if (before[r.day] !== r.print) { console.log(r.day + ': new or still changing, checked again next time.'); return; }
      if (r.empty.length && Date.now() < deadline_(r.day)) { console.log(r.day + ': waiting for ' + r.empty.join(', ')); return; }
      if (send_(to, r) === 'again') { failed++; return; }
      done.push(r.day);
      // Connect remembers every day it has posted; this short list only saves asking again.
      props.setProperty('POSTED_DAYS', JSON.stringify(done.slice(-100)));
    });
    props.setProperty('SEEN', JSON.stringify(seen));
    // Failing makes Google e-mail the owner of this script; the report is tried again next time.
    if (failed) throw new Error(failed + ' report(s) could not be posted and will be tried again.');
  } finally {
    lock.releaseLock();
  }
}

/** Posts the newest report now, to see that it works. */
function postLatest() {
  var newest = reports_()[0];
  if (!newest) { console.log('No report found. Run showFolder to see what is there.'); return; }
  send_(settings_(), newest);
}

/** Posts the reports of the last 7 days, oldest first. One that is already there as a table is updated. */
function postLastWeek() {
  var to = settings_(), from = day_(Date.now() - 7 * 86400000);
  reports_().filter(function (r) { return r.day >= from; }).reverse().forEach(function (r) { send_(to, r); });
}

/** Lists the monthly sheets it found and the newest reports in the ones it reads. */
function showFolder() {
  var sheets = sheets_(), use = current_(sheets);
  sheets.forEach(function (s) { console.log((use.indexOf(s) >= 0 ? 'READING  ' : 'not needed now  ') + s.name + '  |  ' + s.path); });
  var reports = reports_(use);
  reports.slice(0, 5).forEach(function (r) {
    console.log('Report of ' + nice_(r.day) + '  |  ' + r.sheet + ', rows ' + r.first + ' to ' + r.last + ', ' + r.sites + ' sites' +
      (r.empty.length ? '  |  at 0: ' + r.empty.join(', ') : ''));
  });
  if (!sheets.length) console.log('No monthly sheet in the folder. Its name must have the month and year, like "Sites DC Load Jan 2027".');
  else if (!reports.length) console.log('No report found in the "' + TAB + '" tab of the sheets marked READING.');
  return reports;
}

function settings_() {
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('CONNECT_URL') || '').trim();
  var secret = (props.getProperty('CONNECT_SECRET') || '').trim();
  if (!/^https:\/\/[^\/]+\/api\/hooks\/[0-9a-f-]{36}$/i.test(url)) throw new Error('Set CONNECT_URL in Script Properties to the webhook address from Connect.');
  if (secret.length < 20) throw new Error('Set CONNECT_SECRET in Script Properties to the webhook secret from Connect.');
  return { url: url, secret: secret };
}

/** The first time, the reports that are already there count as posted. */
function firstTime_(reports) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('POSTED_DAYS')) return false;
  props.setProperty('POSTED_DAYS', JSON.stringify(reports.map(function (r) { return r.day; }).reverse().slice(-100)));
  return true;
}

/** Every Google Sheet with a month and a year in its name, newest month first. */
function sheets_() {
  var out = [], seen = {};
  (function go(folders) {
    folders.forEach(function (x) {
      if (seen[x.folder.getId()]) return;
      seen[x.folder.getId()] = true;
      var files = x.folder.getFilesByType('application/vnd.google-apps.spreadsheet');
      while (files.hasNext()) {
        var f = files.next();
        var m = f.getName().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[^a-z0-9]*(20\d\d)\b/i);
        if (m) out.push({ id: f.getId(), name: f.getName(), path: x.path, month: month_(m[2], m[1]) });
      }
      var inside = [], it = x.folder.getFolders();
      while (it.hasNext()) { var d = it.next(); inside.push({ folder: d, path: x.path + ' / ' + d.getName() }); }
      go(inside);
    });
  })(FOLDERS.map(function (id) { var f = DriveApp.getFolderById(id); return { folder: f, path: f.getName() }; }));
  return out.sort(function (a, b) { return a.month < b.month ? 1 : a.month > b.month ? -1 : 0; });
}

/** This month's sheets and last month's: the last day's report comes after the month has ended. */
function current_(sheets) {
  var now = day_(Date.now()).slice(0, 7), y = Number(now.slice(0, 4)), m = Number(now.slice(5));
  var before = m === 1 ? (y - 1) + '-12' : y + '-' + two_(m - 1);
  return sheets.filter(function (s) { return s.month === now || s.month === before; });
}

/** The reports in those sheets, newest day first, each day once. */
function reports_(sheets) {
  var byDay = {}, today = day_(Date.now());
  (sheets || current_(sheets_())).forEach(function (s) {
    var tab = SpreadsheetApp.openById(s.id).getSheetByName(TAB);
    if (!tab || !tab.getLastRow()) return;
    var range = tab.getRange(1, 1, Math.min(tab.getLastRow(), TOP_ROWS), Math.min(tab.getLastColumn(), 20));
    var values = range.getDisplayValues(), real = null;
    // "####" is a number that is too wide for its column: take the number itself.
    values.forEach(function (row, i) {
      row.forEach(function (v, c) {
        if (!/^\s*#{2,}\s*$/.test(v)) return;
        real = real || range.getValues();
        if (typeof real[i][c] === 'number') row[c] = number_(real[i][c]);
      });
    });
    blocks_(values, tab.getLastRow() > TOP_ROWS).forEach(function (r) {
      if (r.day > today) return;
      r.sheet = s.name; r.id = s.id; r.gid = tab.getSheetId();
      // The same day can be in two sheets: the sheet of its own month counts. In one sheet the upper one counts.
      r.own = r.day.slice(0, 7) === s.month;
      if (!byDay[r.day] || (r.own && !byDay[r.day].own)) byDay[r.day] = r;
    });
  });
  return Object.keys(byDay).sort().reverse().map(function (d) { return byDay[d]; });
}

/** Cuts the tab into its reports. Each begins with a row that has "31 December 2026" or "Date- 25 DECEMBER 2026" in a cell. */
function blocks_(values, cut) {
  var starts = [];
  values.forEach(function (row, i) {
    for (var c = 0; c < row.length; c++) {
      var m = row[c].match(/^\s*(?:date\s*[-:\u2013]?\s*)?(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(20\d\d)\s*$/i);
      if (m && MONTHS.indexOf(m[2].toLowerCase()) >= 0) { starts.push({ row: i, day: month_(m[3], m[2]) + '-' + two_(Number(m[1])) }); return; }
    }
  });
  var out = [];
  starts.forEach(function (s, n) {
    if (cut && n === starts.length - 1) return; // it may go on below the rows that were read
    var end = n + 1 < starts.length ? starts[n + 1].row : values.length;
    while (end > s.row + 1 && !values[end - 1].join('').trim()) end--;
    var head = -1, nameCol = -1, genCol = -1;
    for (var i = s.row; i < end && head < 0; i++) {
      nameCol = find_(values[i], /^(site|plant)\s*name/i);
      if (nameCol >= 0) { head = i; genCol = find_(values[i], /^(actual\s*)?gen/i); }
    }
    if (head < 0 || genCol < 0) return;
    var width = values[head].length;
    while (width > 1 && !values[head][width - 1].trim()) width--;
    var sites = [], empty = [], total = null;
    for (var j = head + 1; j < end; j++) {
      // "Reporting sites" or "All sites": no number in front, and a generation.
      if (sites.length && !total && !values[j][0].trim() && values[j][nameCol].trim() && amount_(values[j][genCol]) > 0) total = values[j].slice(0, width);
      if (!/^\s*\d+(\.0+)?\s*$/.test(values[j][0]) || !values[j][nameCol].trim()) continue;
      sites.push(values[j].slice(0, width));
      if (!/#/.test(values[j][genCol]) && !(amount_(values[j][genCol]) > 0)) empty.push(values[j][nameCol].split(/\s*-/)[0].trim());
    }
    if (!sites.length) return;
    out.push({ day: s.day, first: s.row + 1, last: end, head: values[head].slice(0, width), rows: sites, total: total, nameCol: nameCol, genCol: genCol, sites: sites.length, empty: empty, print: print_(values.slice(s.row, end)) });
  });
  return out;
}

/** 'done': posted. 'again': try next time. */
function send_(to, r) {
  var res;
  try {
    res = UrlFetchApp.fetch(to.url, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + to.secret },
      // With the same key again Connect updates the post it already has.
      payload: JSON.stringify({ key: 'daily-report-' + r.day, text: text_(r), card: card_(r) }),
      muteHttpExceptions: true
    });
  } catch (e) {
    console.log(r.day + ': not posted. ' + e);
    return 'again';
  }
  var code = res.getResponseCode(), said = res.getContentText();
  console.log(r.day + ': ' + (code === 200 ? 'posted in Connect' : 'Connect answered ' + code + ' ' + said.slice(0, 300)));
  return code === 200 ? 'done' : 'again';
}

/** The message above the table. */
function text_(r) {
  return 'Dear Team,\nPlease find below the ' + TITLE + ' for ' + nice_(r.day) + '.' +
    (r.empty.length ? '\nNo generation in the sheet: ' + r.empty.join(', ') + '.' : '') +
    '\n\nThis is a system-generated report from the O&M team\'s Google Sheet. Use Snapshot, Excel or PDF under the table to save the full report.';
}

/** The report as a table card in the sheet's colours: its own columns, every site, and its totals row if it has one. */
function card_(r) {
  var head = r.head.map(function (h) { return h.trim().replace(/\s+/g, ' '); }), last = head.length - 1;
  var yieldCol = find_(head, /^(daily yield|specific yield|s\.?\s?y\b)/i), dcCol = find_(head, /^dc(?!\s*cuf)/i);
  var kwh = 0, dc = 0, best = null, tones = [];
  var bands = BANDS.map(function (b) { return { tone: b.tone, label: b.label, title: b.title, range: b.range, items: [] }; });
  r.rows.forEach(function (row) {
    var gen = amount_(row[r.genCol]), kwp = dcCol < 0 ? NaN : amount_(row[dcCol]), name = row[r.nameCol].trim().replace(/\s+/g, ' ');
    var y = kwp > 0 ? gen / kwp : yieldCol < 0 ? NaN : amount_(row[yieldCol]);
    if (!(gen > 0) || isNaN(y)) { tones.push(null); return; }
    kwh += gen;
    dc += kwp || 0;
    var b = 0;
    while (y < BANDS[b].from) b++;
    bands[b].items.push({ name: name, value: y.toFixed(2) });
    tones.push(BANDS[b].tone);
    if (!best || y > best.y) best = { y: y, name: name };
  });
  var fromSheet = function (col, otherwise) { var n = r.total && col >= 0 ? amount_(r.total[col]) : NaN; return n > 0 ? n : otherwise; };
  var allYield = fromSheet(yieldCol, dc ? kwh / dc : NaN);
  return {
    type: 'table',
    style: 'report',
    title: HEADING,
    subtitle: nice_(r.day),
    summary: [
      { label: 'Sites', value: (r.sites - r.empty.length) + ' of ' + r.sites },
      { label: 'Generation', value: number_(fromSheet(r.genCol, kwh)) + ' kWh' },
      { label: 'Daily yield', value: isNaN(allYield) ? '–' : allYield.toFixed(2) + ' kWh/kWp' },
      { label: 'Highest yield', value: best ? best.name + ' (' + best.y.toFixed(2) + ' kWh/kWp)' : '–' }
    ],
    bands: bands,
    columns: head.map(function (h, c) {
      var col = { header: (h || '-').slice(0, 60) };
      if (c !== r.nameCol && c !== last) col.align = 'center';
      if (c === r.nameCol || c === r.genCol || c === yieldCol || /^rank$/i.test(h)) col.bold = true;
      return col;
    }),
    rows: r.rows.concat(r.total ? [r.total] : []).map(function (row) {
      return row.map(function (v, c) {
        if (c === 0) return v.trim().replace(/\.0+$/, '');
        // Outage times keep their own lines; the name and the remarks are one text.
        var lines = v.split('\n').map(function (l) { return l.trim().replace(/\s+/g, ' '); }).filter(String);
        return lines.join(c === last || c === r.nameCol ? ' ' : '\n').slice(0, 1000);
      });
    }),
    rowTones: tones.concat(r.total ? ['total'] : []),
    footer: 'Colour bands use unrounded daily yield (kWh/kWp). From the Google Sheet "' + r.sheet + '".',
    link: { label: 'Open sheet', url: 'https://docs.google.com/spreadsheets/d/' + r.id + '/edit#gid=' + r.gid + '&range=A' + r.first }
  };
}

function find_(row, pattern) {
  for (var c = 0; c < row.length; c++) if (pattern.test(row[c].trim())) return c;
  return -1;
}
function print_(rows) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(rows), Utilities.Charset.UTF_8));
}
function amount_(v) { var s = v.replace(/[,\s%]/g, ''); return s ? Number(s) : NaN; }
function number_(n) { return n.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ','); }
function two_(n) { return (n < 10 ? '0' : '') + n; }
function month_(year, name) { return year + '-' + two_(MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1); }
function day_(ms) { return Utilities.formatDate(new Date(ms), ZONE, 'yyyy-MM-dd'); }
function nice_(day) { return Number(day.slice(8)) + ' ' + ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(day.slice(5, 7)) - 1] + ' ' + day.slice(0, 4); }
function deadline_(day) { return new Date(day + 'T' + WAIT_UNTIL + ':00+05:30').getTime() + 86400000; }
