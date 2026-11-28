# קריאות Salesforce לסקיל של הצלחה

כל הקריאות רצות בשם המשתמש שחיבר את הקונקטור. גרסת ה-API: ‏`v62.0` (גם גרסה חדשה יותר עובדת).

## תוכן
1. איתור רשות וממונה (SOQL)
2. הפעולה HtlFoiClaudeAction – קלטים ופלטים
3. דוגמאות מלאות
4. איתור Case קיים
5. שגיאות נפוצות

## 1. איתור רשות וממונה

```
GET /services/data/v62.0/query
q = SELECT Id, Name, Type,
      (SELECT Name, Email, Title FROM Contacts WHERE Email != null AND FoiCommissioner__c = false)
    FROM Account
    WHERE Name LIKE '%הבריאות%' AND Name != 'The Octopus RA'
    ORDER BY Name LIMIT 20
```

- `Type` הוא סוג הרשות, למשל "משרד ממשלתי", "רשות מקומית", "תאגיד סטטוטורי", ולבדיקות "זומר לבדיקה".
- הממונה הוא Contact עם Title ‏"ממונה על חוק חופש המידע" (מתעדכן אוטומטית כל חודש מרשימת הממונים הרשמית). אם יש כמה אנשי קשר עם "ממונה" ב-Title, המייל יישלח לכולם. אם אין אף אחד עם "ממונה", הוא יישלח לכל אנשי הקשר עם מייל. התצוגה המקדימה מראה בדיוק לאן.
- `FoiCommissioner__c = true` פירושו (בניגוד לשם) "אינו ממונה". אנשי קשר כאלה לא מקבלים מייל.
- כל הרשויות מסוג מסוים: `WHERE Type = 'משרד ממשלתי'`. רשויות הבדיקה: `WHERE Type = 'זומר לבדיקה'`.
- תאגידים וגופים עם שמות מקוצרים: נסו כמה מילות מפתח (`'%רכבת%'`, `'%רשות המים%'`). ועדים מקומיים שמורים כ"ועד מקומי <שם>", ומקושרים למועצה האזורית שלהם ב-`ParentId`.

## 2. הפעולה HtlFoiClaudeAction

```
POST /services/data/v62.0/actions/custom/apex/HtlFoiClaudeAction
{"inputs": [ { "action": "...", ...שדות } ]}
```
התשובה: `[{"isSuccess": true, "outputValues": {...}}]`. ‏`isSuccess` הוא הצלחת הקריאה. הצלחת הפעולה עצמה היא `outputValues.ok`, והסבר ב-`outputValues.message`.

### קלטים
| שדה | שימוש |
|---|---|
| `action` | `templates`, `preview`, `send`, `followup_preview`, `followup_send`, `status` |
| `accountId` | הרשות (Id של Account) – לבקשה חדשה |
| `template` | "01".."09", שם התבנית, DeveloperName או Id |
| `subject` | נושא הבקשה **בלי** "בקשת חופש מידע - ". אם ריק, נגזר מנושא התבנית (בתבניות 02–07 זה בדרך כלל מה שרוצים) |
| `body` | גוף הבקשה (חובה בתבנית 01). טקסט רגיל, שורות חדשות נשמרות |
| `period` | תקופת הבקשה (תבניות 02, 03, 05, 06, 07) |
| `detail` | בעלי התפקידים (תבנית 04) |
| `caseRef` | מספר Case או Id – לתזכורת, להתראה ולסטטוס |
| `bulkRequestId` | מה שהחזירה `send` – לסטטוס |
| `testAddress` | שליחת ניסיון: Case אמיתי נוצר, אבל המייל הולך רק לכתובת הזו |
| `bcc` | עותק מוסתר לתיבת השולח: foi@htl.org.il בהצלחה, zomer@octopus.org.il בהתמנון. ברירת מחדל true. אל תשנו בלי סיבה |
| `token` | חובה ב-`send` / `followup_send`: ה-token מהתצוגה המקדימה |

ה-`token` מחושב מכל השדות שמשפיעים על המייל, מהמשתמש ומתאריך היום. כל שינוי – גם רווח בגוף – מחייב preview חדש. Token של אתמול לא תקף היום.

### פלטים
| שדה | |
|---|---|
| `ok`, `message` | הצלחה והסבר בעברית |
| `sender`, `canSend` | המשתמש המחובר והאם מותר לו לשלוח |
| `fromAddress` | הכתובת שהמייל ייצא ממנה |
| `authority`, `toAddresses` | הרשות והנמענים |
| `subject` | הנושא המלא כפי שיישלח |
| `text` | גוף המייל כטקסט – זה מה שמציגים למשתמש |
| `html` | גוף המייל כ-HTML (אין צורך להציג) |
| `attachments` | שמות הקבצים שיצורפו, שורה לכל קובץ |
| `token` | לשליחה |
| `bulkRequestId` | אחרי `send` |
| `caseId`, `caseNumber` | אחרי status / followup |
| `data` | JSON: רשימת התבניות (templates) או פרטי ה-Case, המיילים והתשובות המקושרות (status) |

## 3. דוגמאות

**תצוגה מקדימה – יומני שרים, רשות בדיקה:**
```json
{"inputs":[{"action":"preview","accountId":"001Q500001IqnftIAB","template":"02",
  "period":"רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)"}]}
```

**שליחה של אותה בקשה (אחרי אישור):**
```json
{"inputs":[{"action":"send","accountId":"001Q500001IqnftIAB","template":"02",
  "period":"רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)","token":"690adf3a68364b1f"}]}
```

**בקשה כללית:**
```json
{"inputs":[{"action":"preview","accountId":"001...","template":"01",
  "subject":"הוצאות פרסום ודוברות 2025",
  "body":"1. פירוט ההוצאות על פרסום, יחסי ציבור ודוברות בשנת 2025 (1.1.2025 עד 31.12.2025), בחלוקה לפי ספק, נושא הקמפיין וסכום.\n2. ההסכמים עם משרדי הפרסום ויחסי הציבור שפעלו בתקופה זו, לרבות כל נספח, הארכה ושינוי."}]}
```

**סטטוס אחרי שליחה:**
```json
{"inputs":[{"action":"status","bulkRequestId":"a0X..."}]}
```

**תזכורת מתוך Case קיים:**
```json
{"inputs":[{"action":"followup_preview","caseRef":"00037845","template":"08"}]}
```

## 4. איתור Case קיים

```
SELECT Id, CaseNumber, Subject, Status, Account.Name, Request_d__c, HTL_Legal_Deadline__c
FROM Case
WHERE RecordType.DeveloperName IN ('HTL_Request','requestRT') AND ParentId = null
  AND (Account.Name LIKE '%הבריאות%' OR Subject LIKE '%יומנים%')
ORDER BY Request_d__c DESC LIMIT 20
```
- `ParentId != null` הוא תשובה של רשות שהנתב קישר לבקשה, לא בקשה.
- בקשות פתוחות של הצלחה שעבר מועדן: `IsClosed = false AND HTL_Legal_Deadline__c < TODAY AND RecordType.DeveloperName = 'HTL_Request'`.

## 5. שגיאות נפוצות

| הודעה | מה לעשות |
|---|---|
| `NOT_FOUND` על נתיב הפעולה | הקונקטור מחובר ל-org אחר, או שלמשתמש אין את ה-Permission Set ‏"HTL - בקשות חופש מידע מתוך Claude". פנו למנהל המערכת |
| "השליחה נחסמה: הנתונים שונים ממה שהוצג..." | הריצו preview שוב, הציגו, קבלו אישור |
| "אין כתובת ממונה" | הוסיפו Contact עם מייל ו-Title ממונה, או בחרו רשות אחרת |
| "התבנית ... דורשת את תקופת הבקשה" | הוסיפו `period` |
| "שליחת בקשות ... מותרת רק למשתמשים" | המשתמש המחובר אינו שולח מורשה. אפשר תצוגה מקדימה בלבד |
| "אין מספיק מכסת מיילים יומית" | מכסת ה-Salesforce היומית נגמרה. נסו מחר |
