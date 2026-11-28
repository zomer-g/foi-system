# מדריך: משתמשי ה-API של HTL ב-Salesforce

## מה כבר הוקם (29.10.2026)

| | קריאה בלבד | קריאה וכתיבה |
|---|---|---|
| משתמש | `HTL API Read Only` | `HTL API Read Write` |
| Username | `htl-api-readonly@htl.integration` | `htl-api-readwrite@htl.integration` |
| רישיון | Salesforce Integration + PSL `Salesforce API Integration` | אותו דבר |
| Profile | Minimum Access - API Only Integrations | אותו דבר |
| Permission Set | `HTL API Read Only` | `HTL API Read Write` |
| אובייקטים | Case, Account, Contact, FOI Court Case: Read + View All | אותם אובייקטים: Read + Create + Edit + View All, **בלי Delete** |
| שדות | Read לכל השדות, גם ב-Task/Event | Read לכל השדות, Edit לכל שדה שניתן לעריכה (לא בנוסחאות, לא ב-Task/Event) |
| פעילויות | Edit Tasks + Edit Events (בסיילספורס אין הרשאת "קריאה בלבד" לפעילויות) | אותו דבר |
| Public Group | — | `HTL API Write` (המשתמש חבר בו) |

המייל של שני המשתמשים הוא zomerg@gmail.com, כך שמיילי האימות מגיעים אליך.

---

## שלב א' — Sharing Rule לכתיבה ב-Cases (רק למשתמש הכתיבה)

Case מוגדר ב-Org כ-**Private**, ולכן משתמש הכתיבה יכול לקרוא הכל (View All) אבל לערוך רק תיקים שמשותפים איתו. "Modify All" מחייב גם Delete, ולכן לא השתמשתי בו.

1. Setup ← Quick Find: **Sharing Settings**
2. גלילה ל-**Case Sharing Rules** ← **New**
3. Label: `HTL API Write - edit all cases`
4. Rule Type: **Based on record owner**
5. Case: owned by members of: **Public Groups ← All Internal Users**
6. Share with: **Public Groups ← HTL API Write**
7. Case Access: **Read/Write** ← **Save**

(חישוב השיתוף על 36 אלף תיקים לוקח כמה דקות. Salesforce שולח מייל כשהוא מסתיים.)

---

## שלב ב' — External Client App לכל משתמש (פעמיים)

חוזרים על השלבים פעם אחת לכל משתמש. כך כל דשבורד מקבל מפתח משלו, ואפשר לבטל אחד בלי לפגוע בשני.

| | אפליקציה 1 | אפליקציה 2 |
|---|---|---|
| External Client App Name | `HTL Dashboard Read` | `HTL Dashboard Write` |
| Run As | `htl-api-readonly@htl.integration` | `htl-api-readwrite@htl.integration` |

1. Setup ← Quick Find: **External Client App Manager** ← **New External Client App**
2. **Basic Information:**
   - Name: לפי הטבלה
   - Contact Email: `zomerg@gmail.com`
   - Distribution State: **Local**
3. **API (Enable OAuth Settings)** ← לסמן **Enable OAuth**:
   - Callback URL: `https://login.salesforce.com/services/oauth2/success` (שדה חובה שלא נמצא בשימוש)
   - OAuth Scopes: להוסיף **Manage user data via APIs (api)**
   - Flow Enablement: ✔ **Enable Client Credentials Flow**
   - Security: להשאיר את ברירות המחדל
4. **Create**
5. בלשונית **Policies** ← **Edit** ← לפתוח **OAuth Policies**:
   - ✔ **Enable Client Credentials Flow** (תיבה **שנייה** ונפרדת מזו של שלב 3. בלי שתיהן מתקבלת השגיאה `invalid_client`)
   - **Run As (Username):** לפי הטבלה
   - Permitted Users: **All users may self-authorize**
   - IP Relaxation: **Relax IP restrictions** (לכתובות היציאה של xhostd אין IP קבוע)
   - **Save**

## שלב ג' — הוצאת ה-Client ID וה-Secret

1. External Client App Manager ← ללחוץ על שם האפליקציה
2. לשונית **Settings** ← לפתוח **OAuth Settings**
3. ללחוץ **Consumer Key and Secret**
4. Salesforce שולח קוד אימות למייל ← להזין אותו
5. להעתיק:
   - **Consumer Key** ← זה ה-Client ID
   - **Consumer Secret** ← זה ה-Secret
6. להדביק **ישירות** ל-xhostd (שלב ד'). לא לשלוח בצ'אט, במייל או בווטסאפ.

> שינוי ב-Policies נכנס לתוקף תוך כמה דקות. אם מתקבל `invalid_client` מיד אחרי השמירה, כדאי לחכות 10 דקות.

---

## שלב ד' — מה להזין ב-xhostd

| משתנה | ערך | איך להזין |
|---|---|---|
| `SF_LOGIN_URL` | `https://htl3.my.salesforce.com` | env רגיל |
| `SF_API_VERSION` | `62.0` | env רגיל |
| `SF_RO_CLIENT_ID` | Consumer Key של HTL Dashboard Read | secret |
| `SF_RO_CLIENT_SECRET` | Consumer Secret של HTL Dashboard Read | **secret** |
| `SF_RW_CLIENT_ID` | Consumer Key של HTL Dashboard Write | secret |
| `SF_RW_CLIENT_SECRET` | Consumer Secret של HTL Dashboard Write | **secret** |

בדשבורד לקריאה מגדירים **רק** את זוג ה-RO. את זוג ה-RW מגדירים רק באפליקציה שבאמת צריכה לעדכן.

### כתובות ה-API

| מה | כתובת |
|---|---|
| קבלת token | `POST https://htl3.my.salesforce.com/services/oauth2/token` |
| שאילתת SOQL | `GET https://htl3.my.salesforce.com/services/data/v62.0/query?q=...` |
| רשומה בודדת | `GET/PATCH https://htl3.my.salesforce.com/services/data/v62.0/sobjects/Case/{Id}` |
| יצירה | `POST https://htl3.my.salesforce.com/services/data/v62.0/sobjects/Case` |

גוף בקשת ה-token (`application/x-www-form-urlencoded`):
```
grant_type=client_credentials&client_id=<SF_RO_CLIENT_ID>&client_secret=<SF_RO_CLIENT_SECRET>
```
התשובה מכילה `access_token` ו-`instance_url`. כל קריאה אחר כך נשלחת עם הכותרת `Authorization: Bearer <access_token>`.

> Client Credentials עובד **רק** מול כתובת ה-My Domain (`htl3.my.salesforce.com`). לא `login.salesforce.com`, ולא `salesforce-setup.com`.

### בדיקה עצמית (מהמחשב שלך, אחרי שהגדרת את המשתנים)
```bash
curl -s -X POST "https://htl3.my.salesforce.com/services/oauth2/token" -d grant_type=client_credentials -d client_id="$SF_RO_CLIENT_ID" -d client_secret="$SF_RO_CLIENT_SECRET"
```

---

## הערות
- **הרשאה חדשה נכנסת לתוקף רק בסשן חדש.** Client Credentials ממחזר את הסשן הקיים של ה-Run As, ולכן כדאי שהדשבורד יבצע revoke ל-token פעם בשעה.
- **EmailMessage וקבצים** נגישים דרך התיק שהם שייכים אליו (Case), בלי הרשאה נפרדת.
- **ביטול גישה מיידי:** לבטל את ה-External Client App, או להשבית את המשתמש (Setup ← Users ← Edit ← להוריד את Active).
- **צריכת API:** ל-Enterprise יש מכסה יומית משותפת לכל ה-Org. בדשבורד עדיף מראה (Postgres) עם סנכרון אינקרמנטלי על פני שאילתות חיות בכל טעינת דף.
