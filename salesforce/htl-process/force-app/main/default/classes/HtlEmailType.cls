/**
 * סוג המסמך של כל מייל מהרשות בבקשה: מה הנתב מסווג, ומה המשתמש קבע.
 *
 * הסיווג של המערכת מחושב בכל קריאה (HtlEmailRouter.classifyFull), ולכן תמיד לפי הכללים הנוכחיים. לתיק מענה, הסוג
 * שנרשם בו (HTL_Email_Type__c) שייך למייל הראשון שלו. מה שהמשתמש קבע נשמר במייל (HTL_Email_Type_Manual__c).
 *
 * קביעה ידנית מעדכנת את הבקשה באותם כללים של הנתב: אם הסוג הקודם של המייל רשם בבקשה תאריך מהיום של המייל, התאריך
 * מוסר והסטטוס מחושב מחדש; אחר כך הסוג החדש רושם את התאריך שלו (אם עוד אין) ומקדם את הסטטוס.
 */
public with sharing class HtlEmailType {

    public class TypeException extends Exception {}

    public static final List<String> TYPES = new List<String>{
        HtlEmailRouter.T_RECEIPT, HtlEmailRouter.T_EXT_B, HtlEmailRouter.T_EXT_C, HtlEmailRouter.T_THIRD,
        HtlEmailRouter.T_THIRD_ACCEPT, HtlEmailRouter.T_THIRD_REJECT, HtlEmailRouter.T_CLARIFY, HtlEmailRouter.T_DECISION,
        HtlEmailRouter.T_REMINDER, HtlEmailRouter.T_OTHER, HtlEmailRouter.T_NOISE
    };
    static final Integer MAX_MAILS = 60;

    public class Row {
        public Id id;
        public String auto;       // מה הנתב מסווג עכשיו
        public String recorded;   // הסוג שנרשם בתיק המענה, כשזה המייל הראשון שלו
        public String manual;     // מה המשתמש קבע
        public String type;       // הסוג בפועל: ידני, אחרת הרשום, אחרת של המערכת
        public Boolean opensReply = false;  // המייל הראשון של תיק מענה
    }

    static Boolean ours(String addr) {
        return HtlEmailRouter.isOurs(addr) || (addr != null && addr.toLowerCase().contains('octopus.org.il'));
    }

    static Id rootOf(Id caseId) {
        Case c = [SELECT Id, ParentId, Parent.ParentId FROM Case WHERE Id = :caseId];
        return c.Parent?.ParentId ?? c.ParentId ?? c.Id;
    }

    /** הסוגים של כל המיילים מהרשות במשפחת הבקשה (הבקשה, המענים ומעניהם), לפי Id של המייל. */
    public static Map<Id, Row> rows(Id rootId, Set<Id> only) {
        Map<Id, Case> fam = new Map<Id, Case>([SELECT Id, HTL_Email_Type__c FROM Case
            WHERE Id = :rootId OR ParentId = :rootId OR Parent.ParentId = :rootId LIMIT 200]);
        // המייל הראשון בכל תיק מענה הוא זה שהסוג הרשום בתיק שייך לו
        Map<Id, Id> firstOf = new Map<Id, Id>();
        for (EmailMessage e : [SELECT Id, ParentId FROM EmailMessage WHERE ParentId IN :fam.keySet() AND ParentId != :rootId
                               ORDER BY MessageDate ASC LIMIT 2000]) {
            if (!firstOf.containsKey(e.ParentId)) firstOf.put(e.ParentId, e.Id);
        }
        Map<Id, Row> out = new Map<Id, Row>();
        List<EmailMessage> mails = only == null
            ? [SELECT Id, ParentId, Subject, FromAddress, TextBody, HtmlBody, MessageDate, HTL_Email_Type_Manual__c FROM EmailMessage
               WHERE ParentId IN :fam.keySet() AND Incoming = true ORDER BY MessageDate DESC LIMIT :MAX_MAILS]
            : [SELECT Id, ParentId, Subject, FromAddress, TextBody, HtmlBody, MessageDate, HTL_Email_Type_Manual__c FROM EmailMessage
               WHERE Id IN :only AND ParentId IN :fam.keySet()];
        for (EmailMessage e : mails) {
            if (ours(e.FromAddress)) continue;
            Row r = new Row();
            r.id = e.Id;
            r.auto = HtlEmailRouter.classifyFull(e);
            r.opensReply = e.ParentId != rootId && firstOf.get(e.ParentId) == e.Id;
            if (r.opensReply) {
                String t = fam.get(e.ParentId).HTL_Email_Type__c;
                // עותק BCC שלנו פותח את תיק המשנה ("בקשה"): הסוג הזה לא שייך למייל של הרשות
                if (t != null && t != HtlEmailRouter.T_REQUEST) r.recorded = t;
            }
            r.manual = e.HTL_Email_Type_Manual__c;
            r.type = r.manual ?? r.recorded ?? r.auto;
            out.put(e.Id, r);
        }
        return out;
    }

    public static Map<String, Object> load(Id caseId) {
        return new Map<String, Object>{ 'types' => TYPES, 'emails' => rows(rootOf(caseId), null).values() };
    }

    /** קביעת הסוג של מייל אחד, ועדכון הבקשה לפיו. מחזיר את הסוגים מחדש. */
    public static Map<String, Object> setType(Id caseId, Id emailId, String type) {
        if (!TYPES.contains(type)) throw new TypeException('סוג מסמך לא מוכר.');
        Id rootId = rootOf(caseId);
        Row prev = rows(rootId, new Set<Id>{ emailId }).get(emailId);
        if (prev == null) throw new TypeException('המייל לא נמצא בבקשה הזו, או שהוא לא מהרשות.');
        EmailMessage e = [SELECT Id, ParentId, Subject, MessageDate FROM EmailMessage WHERE Id = :emailId];
        Case req = [SELECT Id, OwnerId, Status, IsClosed, close_reason__c, Authority_Ref__c, Request_d__c, Receipt_d__c,
                           EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c
                    FROM Case WHERE Id = :rootId];
        Date d = (e.MessageDate ?? Datetime.now()).date();
        Boolean htlProcess = req.OwnerId == HtlEmailRouter.htlUserId();

        String prevField = HtlEmailRouter.DATE_FIELD_OF.get(prev.type);
        String nextField = HtlEmailRouter.DATE_FIELD_OF.get(type);
        if (prevField != null && prevField != nextField && req.get(prevField) == d) {
            req.put(prevField, null);
            HtlEmailRouter.rederiveStatus(req, htlProcess);
        }
        String ref = HtlEmailRouter.requestRef(e.Subject);
        if (htlProcess) HtlEmailRouter.applyToRequest(req, type, d, ref);
        else HtlEmailRouter.applyToZomerRequest(req, type, d, ref);
        update req;

        if (prev.opensReply) {
            // המייל הראשון של תיק מענה: גם הסוג של התיק עצמו
            Case reply = [SELECT Id, HTL_Email_Type__c FROM Case WHERE Id = :e.ParentId];
            if (reply.HTL_Email_Type__c != HtlEmailRouter.T_REQUEST) {
                reply.HTL_Email_Type__c = type;
                update reply;
            }
        }
        update new EmailMessage(Id = emailId, HTL_Email_Type_Manual__c = type);
        return load(rootId);
    }
}
