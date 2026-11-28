/**
 * הבקשות של ההרצה הבאה של תזמון: Case בסטטוס "מתוזמנת" לכל רשות, שנוצר כבר בשמירת התזמון.
 * על ה-Case רואים ועורכים את הנוסח ומצרפים קבצים (למשל אישור תשלום אגרה), ובמועד ההרצה המייל נשלח ממנו.
 * עד השליחה אין תאריך בקשה (Request_d__c), ולכן אין מועד לפי החוק והנתב לא מתייחס אליו כבקשה.
 * עריכת התזמון מעדכנת את הבקשות שעדיין מתוזמנות: המועד תמיד מהתזמון, והנוסח רק אם לא נערך ידנית ב-Case.
 */
public without sharing class HtlBulkScheduleCases {

    public static final String S_SCHEDULED = 'מתוזמנת';
    public static final String S_CLOSED = 'Closed';
    public static final String R_CANCELLED = 'תזמון בוטל';

    public static List<Case> scheduled(Set<Id> scheduleIds) {
        return [SELECT Id, AccountId, Account.Name, ContactId, Subject, Description, HTL_Bulk_Schedule__c, HTL_Scheduled_Send__c
                FROM Case WHERE HTL_Bulk_Schedule__c IN :scheduleIds AND Status = :S_SCHEDULED ORDER BY Account.Name];
    }

    /**
     * מתאים את הבקשות המתוזמנות לתזמון: רשות חדשה מקבלת Case, רשות שהוסרה מתבטלת, והקיימות מתעדכנות.
     * before = התזמון לפני העריכה (null ביצירה או אחרי הרצה). תזמון שהסתיים או שאין לו הרצה הבאה לא מקבל בקשות חדשות.
     */
    public static void sync(HTL_Bulk_Schedule__c s, HTL_Bulk_Schedule__c before) {
        List<Case> existing = scheduled(new Set<Id>{ s.Id });
        if (s.Status__c == HtlBulkScheduleService.S_DONE || s.Next_Run__c == null) {
            cancel(existing);
            return;
        }
        Set<Id> target = new Set<Id>(HtlBulkScheduleService.accountIds(s));
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(target);
        Date runDate = s.Next_Run__c.date();

        Map<Id, Case> byAccount = new Map<Id, Case>();
        List<Case> drop = new List<Case>();
        for (Case c : existing) {
            if (target.contains(c.AccountId) && !byAccount.containsKey(c.AccountId)) byAccount.put(c.AccountId, c);
            else drop.add(c);
        }

        Map<Id, Account> accounts = new Map<Id, Account>([SELECT Id, Name FROM Account WHERE Id IN :target]);
        List<Case> upserts = new List<Case>();
        for (Id accId : target) {
            HtlBulkRecipients.Recipient r = rec.get(accId);
            Account a = accounts.get(accId);
            Case c = byAccount.get(accId);
            if (c == null) {
                // רשות בלי כתובת ממונה לא מקבלת בקשה, כמו בשליחה ידנית. הרצת הניסיון מציגה אותה כחסרה.
                if (r == null || r.emails.isEmpty() || a == null) continue;
                c = newCase(s, a, r, runDate);
            } else {
                c.HTL_Scheduled_Send__c = s.Next_Run__c;
                if (before != null && before.Next_Run__c != null && a != null) {
                    // הנוסח מתעדכן רק אם ה-Case עדיין זהה למה שהתזמון הקודם יצר (לא נערך ידנית)
                    if (c.Subject == subject(before, before.Next_Run__c.date())) c.Subject = subject(s, runDate);
                    if (c.Description == description(before, a, r, before.Next_Run__c.date())) c.Description = description(s, a, r, runDate);
                }
            }
            upserts.add(c);
        }
        if (!upserts.isEmpty()) upsert upserts;
        cancel(drop);
    }

    /** מבטל בקשות שעדיין מתוזמנות: נסגרות עם סיבת סגירה "תזמון בוטל". */
    public static void cancel(List<Case> cases) {
        List<Case> updates = new List<Case>();
        for (Case c : cases) {
            updates.add(new Case(Id = c.Id, Status = S_CLOSED, close_reason__c = R_CANCELLED, HTL_Scheduled_Send__c = null));
        }
        if (!updates.isEmpty()) update updates;
    }

    public static void cancelFor(Set<Id> scheduleIds) {
        cancel(scheduled(scheduleIds));
    }

    /** Case כמו בשליחה ידנית (HtlBulkRequestBatch.newCase), אבל בסטטוס "מתוזמנת", בלי תאריך בקשה ובבעלות בעל התזמון. */
    static Case newCase(HTL_Bulk_Schedule__c s, Account a, HtlBulkRecipients.Recipient r, Date runDate) {
        Boolean htl = isHtl(s);
        HTL_Bulk_Request__c shape = new HTL_Bulk_Request__c(
            Subject__c = HtlBulkScheduleService.fill(s.Subject__c, HtlBulkScheduleService.periodText(s, runDate)),
            Body__c = description(s, a, r, runDate),
            Period__c = HtlBulkScheduleService.periodText(s, runDate),
            Detail__c = s.Detail__c
        );
        Case c = HtlBulkRequestBatch.newCase(a.Id, r.contactId, shape, htl);
        if (!htl) c.OwnerId = s.OwnerId;
        c.Subject = subject(s, runDate);
        c.Subject_R__c = c.Subject.removeStart(HtlBulkRequestController.SUBJECT_PREFIX).left(255);
        c.Status = S_SCHEDULED;
        c.Request_d__c = null;
        c.HTL_Bulk_Request__c = null;
        c.HTL_Bulk_Schedule__c = s.Id;
        c.HTL_Scheduled_Send__c = s.Next_Run__c;
        return c;
    }

    /** בקשה של הצלחה (Case של משתמש הצלחה) או בקשה אישית, לפי בעל התזמון ולא לפי מי שמריץ את הקוד. */
    public static Boolean isHtl(HTL_Bulk_Schedule__c s) {
        String email = s.Owner != null && s.Owner.Email != null ? s.Owner.Email : UserInfo.getUserEmail();
        return HtlEmailRouter.isOurs(email);
    }

    /** "בקשת חופש מידע - " ועוד נושא התזמון. נושא שכבר מתחיל בקידומת לא מקבל אותה פעמיים. */
    public static String subject(HTL_Bulk_Schedule__c s, Date runDate) {
        String text = HtlBulkScheduleService.fill(s.Subject__c, HtlBulkScheduleService.periodText(s, runDate));
        String prefix = HtlBulkRequestController.SUBJECT_PREFIX;
        if (text != null && text.trim().startsWith(prefix.trim())) text = text.trim().removeStart(prefix.trim()).trim();
        return HtlBulkRequestController.subjectFor(text).left(255);
    }

    /** נוסח הבקשה ל-Case: הטקסט של התזמון אחרי מילוי התקופה, הרשות והממונה, כך שב-Case רואים את הנוסח שיישלח. */
    public static String description(HTL_Bulk_Schedule__c s, Account a, HtlBulkRecipients.Recipient r, Date runDate) {
        String text = HtlBulkScheduleService.fill(s.Body__c, HtlBulkScheduleService.periodText(s, runDate));
        if (text == null) return null;
        String names = r == null ? '' : String.join(r.names, ', ');
        return text.replace(HtlBulkRequestBatch.PH_AUTHORITY, a.Name).replace(HtlBulkRequestBatch.PH_COMMISSIONER, names);
    }
}
