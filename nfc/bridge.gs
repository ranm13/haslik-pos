/**
 * HaSlik – NFC test bridge (D31). Paste into the Apps Script of the NFC spreadsheet
 * (Extensions → Apps Script), then follow nfc/README.md.
 *
 * The phone page (nfc/index.html on GitHub Pages) POSTs every scan here and this script logs it in
 *   סריקות  – זמן | מזהה תג | מספר סידורי | תוצאה | שם     (one row per scan; the tablet polls it)
 * Members, tags and balances live in the main app's spreadsheet (D32). The old תגים tab here is unused.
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

/** Logs the scan; the tablet (main app) reads the latest row while it waits for a tag (D32). */
function scan_(req) {
  var tagId = String(req.tagId || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new Error('מזהה תג לא תקין');
  var serial = String(req.serial || '').replace(/[^0-9a-fA-F:]/g, '').slice(0, 40);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SCANS).appendRow([new Date(), "'" + tagId, "'" + serial, 'נקלט', '']);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
