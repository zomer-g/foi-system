/**
 * בקשה לאישור קבלה: בקשת חופש מידע פתוחה שעברו 14 ימים מהגשתה, בלי תאריך אישור קבלה ובלי אף מייל מהרשות,
 * מקבלת משימה אחת לבעלים "לשלוח בקשה לאישור קבלה". שום דבר לא נשלח לרשות: שולחים ידנית מסרגל התבניות
 * (תבנית "10 - בקשה לאישור קבלת בקשה"). רץ כל יום מתוך HtlDeadlineJob.
 * בקשה בת יותר מ-30 יום לא נכללת: המועד כבר חלף, ומתאימות לה תבניות 08 ו-09.
 */
public without sharing class HtlReceiptReminder {

    public static final String TASK_PREFIX = 'לשלוח בקשה לאישור קבלה';
    public static final Integer AFTER_DAYS = 14;
    public static final Integer MAX_AGE = 30;
    static final Set<String> SKIP_STATUS = new Set<String>{ 'מתוזמנת', 'טיוטה' };

    public static Integer run() {
        return run(Date.today().addDays(-MAX_AGE), Date.today().addDays(-AFTER_DAYS));
    }

    public static Integer run(Date fromDate, Date toDate) {
        List<Case> due = new List<Case>();
        Set<Date> dates = new Set<Date>();
        for (Case c : [SELECT Id, OwnerId, Owner.Email, CaseNumber, Subject, Request_d__c,
                              (SELECT Id FROM Cases LIMIT 1),
                              (SELECT Incoming, FromAddress, ToAddress FROM EmailMessages ORDER BY MessageDate LIMIT 50)
                       FROM Case
                       WHERE IsClosed = false AND ParentId = null AND Receipt_d__c = null
                         AND Request_d__c >= :fromDate AND Request_d__c <= :toDate
                         AND Status NOT IN :SKIP_STATUS
                         AND (HTL_Mail_Category__c = null OR HTL_Mail_Category__c = 'FOI')
                         AND (HTL_Email_Type__c = :HtlEmailRouter.T_REQUEST OR RecordType.DeveloperName = 'requestRT')]) {
            // הבקשה יצאה מאיתנו, ואין מענה שקושר אליה ואין מייל מהרשות
            if (!c.Cases.isEmpty() || answered(c) || !sentByUs(c)) continue;
            due.add(c);
            dates.add(c.Request_d__c);
        }
        if (due.isEmpty()) return 0;

        // עותק תאום (העותק שחזר ב-BCC) שקיבל את התשובה במקום הבקשה: אותו יום, אותה כתובת נמען
        Set<String> answeredTwins = new Set<String>();
        for (Case t : [SELECT Id, Owner.Email, Request_d__c, Receipt_d__c, (SELECT Id FROM Cases LIMIT 1),
                              (SELECT Incoming, FromAddress, ToAddress FROM EmailMessages ORDER BY MessageDate LIMIT 50)
                       FROM Case
                       WHERE ParentId = null AND Request_d__c IN :dates
                         AND (HTL_Email_Type__c = :HtlEmailRouter.T_REQUEST OR RecordType.DeveloperName = 'requestRT')]) {
            if (t.Receipt_d__c != null || !t.Cases.isEmpty() || answered(t)) answeredTwins.add(twinKey(t));
        }

        Set<Id> reminded = new Set<Id>();
        for (Task t : [SELECT WhatId FROM Task WHERE WhatId IN :due AND Subject LIKE :(TASK_PREFIX + '%')]) reminded.add(t.WhatId);

        List<Task> tasks = new List<Task>();
        for (Case c : due) {
            if (reminded.contains(c.Id) || answeredTwins.contains(twinKey(c))) continue;
            Task t = new Task(
                WhatId = c.Id,
                Subject = (TASK_PREFIX + ' - ' + (c.Subject == null ? '' : c.Subject)).left(255),
                ActivityDate = Date.today(),
                Status = 'Not Started',
                Description = 'הבקשה הוגשה ב-' + c.Request_d__c.format() + ' ועדיין לא התקבל אישור קבלה מהרשות. '
                    + 'לשלוח מסרגל התבניות את "10 - בקשה לאישור קבלת בקשה", אחרי בדיקת הטקסט. '
                    + 'אם אישור הקבלה כבר הגיע ולא קושר, לקשר אותו ולמלא את תאריך אישור הקבלה.'
            );
            if (String.valueOf(c.OwnerId).startsWith('005')) t.OwnerId = c.OwnerId; // תור לא יכול להיות בעלים של משימה
            tasks.add(t);
        }
        if (!tasks.isEmpty()) insert tasks;
        return tasks.size();
    }

    // מייל נכנס שלא יצא מאיתנו (גם לא עותק BCC מכתובת הבעלים, למשל Gmail) = הרשות ענתה
    static Boolean answered(Case c) {
        for (EmailMessage m : c.EmailMessages) {
            if (m.Incoming && !ours(m.FromAddress, c)) return true;
        }
        return false;
    }

    static Boolean sentByUs(Case c) {
        for (EmailMessage m : c.EmailMessages) {
            if (!m.Incoming || ours(m.FromAddress, c)) return true;
        }
        return false;
    }

    static Boolean ours(String addr, Case c) {
        String a = addr == null ? '' : addr.toLowerCase();
        String owner = c.Owner == null || c.Owner.Email == null ? null : c.Owner.Email.toLowerCase();
        return HtlEmailRouter.isOurs(a) || a.contains('octopus.org.il') || (owner != null && a.contains(owner));
    }

    static String twinKey(Case c) {
        String to = '';
        for (EmailMessage m : c.EmailMessages) {
            if (m.ToAddress != null) { to = m.ToAddress.toLowerCase(); break; }
        }
        return c.Request_d__c + '|' + to;
    }
}
