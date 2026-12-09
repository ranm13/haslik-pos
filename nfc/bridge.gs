/**
 * HaSlik – NFC test bridge (D31). Paste into the Apps Script of the NFC spreadsheet
 * (Extensions → Apps Script), then follow nfc/README.md.
 *
 * The phone page (nfc/index.html on GitHub Pages) POSTs every scan here. This script owns two tabs:
 *   תגים     – שם חבר | מזהה תג | יתרה | נוצר | מפתח חבר   (rows are added by the tablet app)
 *   סריקות  – זמן | מזהה תג | מספר סידורי | תוצאה | שם     (one row per scan; the tablet polls it)
 * Script Property PIN = the code typed once on the phone. No secrets live in this file.
 */
var TAGS = 'תגים', SCANS = 'סריקות';
var TAG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var MAX_FAILS = 10, LOCK_MINUTES = 10;

/** Run once from the editor: creates the tabs, headers and the "balance ≥ 0" rule. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tags = ensure_(ss, TAGS, ['שם חבר', 'מזהה תג', 'יתרה', 'נוצר', 'מפתח חבר']);
  var scans = ensure_(ss, SCANS, ['זמן', 'מזהה תג', 'מספר סידורי', 'תוצאה', 'שם']);
  tags.getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireNumberGreaterThanOrEqualTo(0).setAllowInvalid(false)
    .setHelpText('היתרה חייבת להיות 0 או יותר').build());
  tags.getRange('D2:D').setNumberFormat('dd/MM/yyyy HH:mm');
  scans.getRange('A2:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  if (!PropertiesService.getScriptProperties().getProperty('PIN')) {
    console.log('✘ חסר Script Property בשם PIN (הקוד שיוקלד בטלפון)');
  }
  console.log('✔ מוכן. מזהה הקובץ (ל-NFC_SHEET_ID באפליקציה הראשית): ' + ss.getId());
}

function ensure_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}

/** Health check: open the /exec link in a browser. */
function doGet() {
  return json_({ ok: true, service: 'haslik-nfc' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    checkPin_(String(req.pin || ''));
    if (req.action === 'ping') return json_({ ok: true });
    if (req.action === 'scan') return json_(scan_(req));
    return json_({ ok: false, error: 'פעולה לא מוכרת' });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function checkPin_(pin) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('fails') || 0);
  if (fails >= MAX_FAILS) throw new Error('יותר מדי ניסיונות שגויים – נסה שוב בעוד ' + LOCK_MINUTES + ' דקות');
  var expected = PropertiesService.getScriptProperties().getProperty('PIN');
  if (!expected) throw new Error('הסקריפט לא מוגדר (PIN חסר)');
  if (pin !== expected) {
    cache.put('fails', String(fails + 1), LOCK_MINUTES * 60);
    throw new Error('קוד שגוי');
  }
}

/** Logs the scan and says whether the tag is linked. The phone has already written a new id if the tag had none. */
function scan_(req) {
  var tagId = String(req.tagId || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new Error('מזהה תג לא תקין');
  var serial = String(req.serial || '').replace(/[^0-9a-fA-F:]/g, '').slice(0, 40);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tag = findTag_(ss.getSheetByName(TAGS), tagId);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ss.getSheetByName(SCANS).appendRow([new Date(), "'" + tagId, "'" + serial, tag ? 'מוכר' : 'לא משויך', tag ? "'" + tag.name : '']);
  } finally {
    lock.releaseLock();
  }
  return tag ? { ok: true, status: 'known', name: tag.name, balance: tag.balance } : { ok: true, status: 'unlinked' };
}

function findTag_(sh, tagId) {
  var last = sh.getLastRow();
  if (last < 2) return null;
  var rows = sh.getRange(2, 1, last - 1, 3).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][1]).replace(/^'/, '').trim() === tagId) {
      return { name: String(rows[i][0]).replace(/^'/, ''), balance: Number(rows[i][2]) || 0 };
    }
  }
  return null;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
