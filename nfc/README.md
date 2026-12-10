# NFC cashier (D31, D32)

An old Android phone (Pixel 6) reads and writes the tags. The tablet runs the main app and its **קופה** tab.

```
tag ──► phone: nfc/index.html (GitHub Pages, Web NFC) – writes haslik:<uuid> on a blank tag
          │ POST scan (tag id only)
          ▼
        NFC bridge script: nfc/bridge.gs (anonymous web app, own PIN) → סריקות tab of the NFC spreadsheet
          ▲
          │ while "charge" waits for a tag, the tablet polls the latest scan (nfc.poll)
        main app (tablet): cart → pos.charge → תגים / ארנק / יומן מכירות + monthly file קופה – yyyy-MM
```

## One-time setup (done 2026-12-09)
- NFC spreadsheet "הסליק – NFC" with its bound bridge script (Script Property `PIN`, `setup` run, deployed as a web app open to Anyone). The IDs are in Claude's memory.
- In the main app, the Script Property `NFC_SHEET_ID` = the NFC spreadsheet's ID. This turns on the קופה tab.
- **Phone:** open `https://ranm13.github.io/haslik-pos/nfc/` in Chrome. The bridge link is built in, so you type only the PIN, once. Tap "התחלת סריקה" (start scanning). Once Chrome has allowed NFC, later visits start scanning by themselves.
- **Catalog:** the `מוצרים` tab in the system spreadsheet (created on first use, with examples). Columns: category, item, price, active, order.

## Test (on `/dev`)

| # | Do | Expect |
|---|---|---|
| 1 | Add items, tap "חיוב", then hold a **blank** tag to the phone | Tablet: "תג חדש" → pick a name → "שיוך … וחיוב". Result shows the name and the balance after a ₪50 top-up minus the order |
| 2 | Same tag, a small order | Charged from the balance, no popup |
| 3 | An order bigger than the balance | "אין מספיק יתרה – לטעון N × ₪50?" → confirm → charged |
| 4 | "בדיקת יתרה" + tag | Name and balance |
| 5 | "ביטול" on the last action in "פעולות במשמרת" | Balance restored. The top-up row in `יומן מכירות` is marked בוטל |
| 6 | A tag of someone removed from the members list | Can buy within the balance, no top-up offered |
| 7 | The next morning (after the 08:00 job), look in Drive, folder "… – יומן מכירות קופה" | File `קופה – yyyy-MM` with one row per item line |
| 8 | "ניהול תגים" + a linked tag → pick another member | The tag now belongs to them. The balance stays with the first member. If the new owner had a tag, it stops working |
| 9 | "ניהול תגים" + a tag → "ניתוק התג" (tap twice) | The tag stops working. The next charge with it asks for a name |

## Limits
- The tablet waits for a scan in one long server call that returns about ¼ s after the phone's report reaches the bridge.
- The tag holds only a random ID that anyone can copy. A real wallet needs locked or signed tags (stage 8).
- The phone page works only while it is open with the screen on. It keeps the screen awake itself.
