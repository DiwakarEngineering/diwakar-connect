/**
 * Diwakar Connect: posts the Sites Daily Performance Report by itself.
 *
 * Every 10 minutes it looks in the Google Drive folder below and in all folders inside it
 * ("2026 Generation Data", "2027 Generation Data", the months...). A report PDF that has
 * arrived is posted in the Connect channel. A file is never posted twice.
 *
 * Setup (once): Project Settings -> Script Properties -> add
 *     CONNECT_URL     the webhook address from Connect
 *     CONNECT_SECRET  its secret
 * then run  setup  and allow access. The log lists what it found.
 * To post the newest report that is already there, run  postLatest.
 */

// The folder's id from its link. Add more, separated by commas, if a year has its own link.
var FOLDERS = ['1hqk-dvVlnC-fNtpyIlaSyhrmu8muxTS-'];
// Only files with this in their name; '' takes every PDF. Example: 'Solar-Performance'
var NAME_CONTAINS = '';
var TITLE = 'Sites Daily Performance Report';

var PDF = 'application/pdf';
var MAX_BYTES = 9 * 1024 * 1024;
var MAX_RUN_MS = 4.5 * 60 * 1000; // Google stops a run after 6 minutes
var SETTLE_MS = 60 * 1000;        // leave a file that is still being written for the next run

/** Run once by hand: checks everything, starts the timer. Files already there are not posted. */
function setup() {
  settings_();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SINCE')) props.setProperty('SINCE', String(Date.now()));
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(10).create();
  showFolder();
  console.log('The timer is on. New reports are posted within about 10 minutes.');
}

/** The timer: posts the reports that arrived since the last run, oldest first. */
function run() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var to = settings_();
    var props = PropertiesService.getScriptProperties();
    var since = Number(props.getProperty('SINCE') || Date.now());
    var done = JSON.parse(props.getProperty('DONE') || '[]');
    var found = files_(since).filter(function (f) {
      return isReport_(f) && arrived_(f) >= since && done.indexOf(f.getId()) < 0 && Date.now() - f.getLastUpdated().getTime() > SETTLE_MS;
    });
    found.sort(function (a, b) { return arrived_(a) - arrived_(b); });
    var failed = 0;
    found.forEach(function (f) {
      if (send_(to, f) === 'again') { failed++; return; }
      done.push(f.getId());
      // Connect remembers every file it has posted; this short list only saves asking again.
      props.setProperty('DONE', JSON.stringify(done.slice(-150)));
    });
    // Failing makes Google e-mail the owner of this script; the files are tried again next time.
    if (failed) throw new Error(failed + ' report(s) could not be posted and will be tried again.');
  } finally {
    lock.releaseLock();
  }
}

/** Posts the newest report that is already in the folder, to see that it works. */
function postLatest() {
  var newest = files_(0).filter(isReport_).sort(function (a, b) { return arrived_(b) - arrived_(a); })[0];
  if (!newest) { console.log('No report PDF in the folder. Run showFolder to see what is there.'); return; }
  send_(settings_(), newest);
}

/** Lists the folders and the newest files, and which of them would be posted. */
function showFolder() {
  var all = [];
  walk_(function (folder, path) {
    console.log('Folder: ' + path);
    var it = folder.getFiles();
    while (it.hasNext()) all.push({ file: it.next(), path: path });
  });
  all.sort(function (a, b) { return arrived_(b.file) - arrived_(a.file); });
  console.log(all.length + ' files. The newest:');
  all.slice(0, 15).forEach(function (x) {
    console.log((isReport_(x.file) ? 'REPORT  ' : 'not a report  ') + x.file.getName() + '  |  ' + x.file.getMimeType() + '  |  ' +
      Utilities.formatDate(x.file.getDateCreated(), 'Asia/Kolkata', 'dd MMM yyyy HH:mm') + '  |  ' + x.path);
  });
}

function settings_() {
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('CONNECT_URL') || '').trim();
  var secret = (props.getProperty('CONNECT_SECRET') || '').trim();
  if (!/^https:\/\/[^\/]+\/api\/hooks\/[0-9a-f-]{36}$/i.test(url)) throw new Error('Set CONNECT_URL in Script Properties to the webhook address from Connect.');
  if (secret.length < 20) throw new Error('Set CONNECT_SECRET in Script Properties to the webhook secret from Connect.');
  return { url: url, secret: secret };
}

function isReport_(f) {
  return f.getMimeType() === PDF && f.getName().toLowerCase().indexOf(NAME_CONTAINS.toLowerCase()) >= 0;
}

function arrived_(f) { return f.getDateCreated().getTime(); }

/** Visits every folder once. */
function walk_(visit) {
  var started = Date.now(), seen = {};
  (function go(folders) {
    folders.forEach(function (x) {
      if (seen[x.folder.getId()]) return;
      if (Date.now() - started > MAX_RUN_MS) throw new Error('The folder is too large to check in one run.');
      seen[x.folder.getId()] = true;
      visit(x.folder, x.path);
      var inside = [], it = x.folder.getFolders();
      while (it.hasNext()) { var f = it.next(); inside.push({ folder: f, path: x.path + ' / ' + f.getName() }); }
      go(inside);
    });
  })(FOLDERS.map(function (id) { var f = DriveApp.getFolderById(id); return { folder: f, path: f.getName() }; }));
}

/** PDFs changed since a time (0: all). */
function files_(since) {
  var out = [], query = "mimeType = '" + PDF + "' and trashed = false";
  if (since) query += " and modifiedDate > '" + new Date(since - 86400000).toISOString().slice(0, 19) + "'";
  walk_(function (folder) {
    var it = folder.searchFiles(query);
    while (it.hasNext()) out.push(it.next());
  });
  return out;
}

/** 'done': posted, already there, or not possible at all. 'again': try next time. */
function send_(to, f) {
  if (f.getSize() > MAX_BYTES) { console.log(f.getName() + ' is larger than 9 MB, not posted.'); return 'done'; }
  var res;
  try {
    res = UrlFetchApp.fetch(to.url, {
      method: 'post',
      headers: { Authorization: 'Bearer ' + to.secret },
      payload: { key: 'drive-' + f.getId(), text: '📄 ' + TITLE + '\n' + f.getName().replace(/\.pdf$/i, ''), file: f.getBlob() },
      muteHttpExceptions: true
    });
  } catch (e) {
    console.log(f.getName() + ': Connect could not be reached. ' + e);
    return 'again';
  }
  var code = res.getResponseCode(), said = res.getContentText().slice(0, 300);
  console.log(f.getName() + ': ' + (code === 200 ? (JSON.parse(res.getContentText()).posted ? 'posted in Connect' : 'was already posted') : 'Connect answered ' + code + ' ' + said));
  // 400: the file itself is refused, trying again won't help. Everything else may pass.
  return code === 200 || code === 400 ? 'done' : 'again';
}
