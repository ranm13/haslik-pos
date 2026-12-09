# NFC test (D31)

An old Android phone reads and writes the tags, and the tablet runs the main app.

```
tag ──► phone: nfc/index.html (GitHub Pages, Web NFC)
          │ POST scan
          ▼
        NFC test script: nfc/bridge.gs (anonymous web app, own PIN)
          │ writes the סריקות row
          ▼
        NFC spreadsheet  ◄── tablet main app polls it (nfc.poll) and links new tags (nfc.link)
```

## One-time setup (dedicated Google account)

1. **NFC spreadsheet.** Create a new Google Sheet named "הסליק – NFC".
2. **Test script.** In that sheet, open Extensions → Apps Script and paste `nfc/bridge.gs` over `Code.gs`.
   - Project Settings → Script Properties → add `PIN`, the code you'll type on the phone.
   - Run `setup` once and allow access. The log prints the spreadsheet ID.
   - Deploy → New deployment → Web app. Set **Execute as: Me** and **Who has access: Anyone**. Copy the `/exec` link.
3. **Main app.** In the main HaSlik project, go to Project Settings → Script Properties and add `NFC_SHEET_ID` = the ID from step 2.
4. **Phone.** Turn on NFC in the phone's settings. Open `https://ranm13.github.io/haslik-pos/nfc/` in Chrome, paste the `/exec` link, enter the PIN, then tap Save and then "Start scanning". Adding the page to the home screen is handy.
5. **Tablet.** Open the main app. An **NFC** button appears at the top. Tap it until it turns green (NFC on).

## Test

| # | Do | Expect |
|---|---|---|
| 1 | Hold a blank tag to the phone | Phone: "כותב מזהה…" then "תג חדש". Tablet: popup asks who it belongs to |
| 2 | Pick a name on the tablet and tap "שיוך" | Toast "התג שויך ל…". New row in `תגים` with balance 0 |
| 3 | Hold the same tag again | Phone shows the name and balance. Tablet shows the name for 5 s |
| 4 | Link a second tag to the same member | Refused: "ל… כבר יש תג" |
| 5 | Tag whose popup was closed without a name | Next scan reuses its ID (no new write) and opens the popup again |
| 6 | Type −5 in a balance cell | The sheet rejects it |

## Limits of the test
- The tablet learns about a scan within about 2 seconds, because it polls.
- The tag only holds a random ID and anyone can copy it. That's fine for a test, but a real wallet needs locking or signing (stage 8).
- The phone page only works while it is open with the screen on. It keeps the screen awake itself.
