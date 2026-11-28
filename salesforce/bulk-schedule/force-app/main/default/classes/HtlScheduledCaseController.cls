/**
 * תצוגה מקדימה ושליחת ניסיון של בקשה מתוזמנת, מתוך דף ה-Case: המייל בדיוק כפי שיישלח מה-Case הזה
 * (נושא, נמען, שולח, גוף מתוך תיאור ה-Case, קבצים מצורפים). משתמש באותה בנייה של השליחה הרוחבית (previewOf / submit).
 * שליחת ניסיון יוצאת לכתובת של המשתמש הנוכחי בלבד ואינה משנה את סטטוס ה-Case.
 */
public with sharing class HtlScheduledCaseController {

    public class CasePreview {
        @AuraEnabled public String subject;
        @AuraEnabled public String toAddress;
        @AuraEnabled public String fromAddress;
        @AuraEnabled public String authority;
        @AuraEnabled public String html;
        @AuraEnabled public List<String> files = new List<String>();
        @AuraEnabled public Boolean bccHtl;
        @AuraEnabled public String templateName;
        @AuraEnabled public Datetime sendAt;
        @AuraEnabled public Id scheduleId;
        @AuraEnabled public String scheduleName;
        @AuraEnabled public Boolean canTestSend;
        @AuraEnabled public String testAddress;
        @AuraEnabled public String note;
    }

    @AuraEnabled
    public static CasePreview preview(Id caseId) {
        Case c = load(caseId);
        HTL_Bulk_Schedule__c s = schedule(c);
        CasePreview p = new CasePreview();
        HtlBulkRequestController.Preview bp;
        try {
            bp = HtlBulkRequestController.previewOf(request(c, s));
        } catch (Exception e) {
            throw error('לא ניתן להציג את המייל: ' + e.getMessage());
        }
        p.subject = bp.subject;
        p.toAddress = bp.sampleTo;
        p.authority = bp.sampleAuthority;
        p.html = bp.sampleHtml;
        // המייל יוצא בשם בעל התזמון (מי שהעבודה רצה בשמו), ולא בשם מי שצופה עכשיו
        p.fromAddress = c.RecordType.DeveloperName == 'HTL_Request' ? HtlBulkRequestController.HTL_FROM : c.Owner.Email;
        p.bccHtl = s != null && s.Bcc_Self__c;
        p.templateName = s == null ? null : s.Template_Name__c;
        p.sendAt = c.HTL_Scheduled_Send__c;
        p.scheduleId = s == null ? null : s.Id;
        p.scheduleName = s == null ? null : s.Name;
        for (ContentDocumentLink l : [SELECT ContentDocument.Title, ContentDocument.FileExtension FROM ContentDocumentLink WHERE LinkedEntityId = :caseId]) {
            p.files.add(fileName(l));
        }
        if (s != null) {
            for (ContentDocumentLink l : [SELECT ContentDocument.Title, ContentDocument.FileExtension FROM ContentDocumentLink WHERE LinkedEntityId = :s.Id]) {
                p.files.add(fileName(l) + ' (מהתזמון)');
            }
        }
        p.canTestSend = HtlBulkRequestController.canSend();
        p.testAddress = UserInfo.getUserEmail();
        if (s != null && s.Template_Id__c != null && c.OwnerId != UserInfo.getUserId()) {
            p.note = 'החתימה בתבנית מוצגת לפי המשתמש הנוכחי. במועד השליחה תופיע החתימה של ' + c.Owner.Name + '.';
        }
        return p;
    }

    /** שולח את המייל של ה-Case לכתובת של המשתמש הנוכחי בלבד. ה-Case נשאר "מתוזמנת" ובלי תאריך בקשה. */
    @AuraEnabled
    public static Id testSend(Id caseId) {
        if (!HtlBulkRequestController.canSend()) {
            throw error('שליחת ניסיון אפשרית רק למשתמשים foi@htl.org.il ו-zomer@octopus.org.il.');
        }
        Case c = load(caseId);
        HtlBulkRequestController.Request req = request(c, schedule(c));
        req.testAddress = UserInfo.getUserEmail();
        req.bcc = false;
        try {
            return HtlBulkRequestController.submit(req);
        } catch (Exception e) {
            throw error('שליחת הניסיון נכשלה: ' + e.getMessage());
        }
    }

    static Case load(Id caseId) {
        List<Case> cases = [SELECT Id, AccountId, Subject, Description, Status, OwnerId, Owner.Email, Owner.Name, RecordType.DeveloperName,
                                   HTL_Bulk_Schedule__c, HTL_Scheduled_Send__c
                            FROM Case WHERE Id = :caseId];
        if (cases.isEmpty()) throw error('הבקשה לא נמצאה.');
        if (cases[0].Status != HtlBulkScheduleCases.S_SCHEDULED) throw error('הבקשה אינה מתוזמנת (סטטוס: ' + cases[0].Status + ').');
        if (cases[0].AccountId == null) throw error('לבקשה אין רשות.');
        return cases[0];
    }

    static HTL_Bulk_Schedule__c schedule(Case c) {
        if (c.HTL_Bulk_Schedule__c == null) return null;
        List<HTL_Bulk_Schedule__c> rows = HtlBulkScheduleService.load(new Set<Id>{ c.HTL_Bulk_Schedule__c });
        return rows.isEmpty() ? null : rows[0];
    }

    /** אותה בקשה שהתזמון שולח, אבל ל-Case הזה בלבד: הנוסח והקבצים של ה-Case, והתבנית, העותק והקבצים של התזמון. */
    static HtlBulkRequestController.Request request(Case c, HTL_Bulk_Schedule__c s) {
        HtlBulkRequestController.Request req = new HtlBulkRequestController.Request();
        req.caseIds = new List<Id>{ c.Id };
        req.accountIds = new List<Id>{ c.AccountId };
        req.subject = c.Subject;
        req.body = c.Description;
        req.templateId = s == null ? null : s.Template_Id__c;
        req.bcc = s != null && s.Bcc_Self__c;
        req.contentDocumentIds = s == null ? new List<Id>() : HtlBulkScheduleService.documentIds(s.Id);
        return req;
    }

    static String fileName(ContentDocumentLink l) {
        return l.ContentDocument.Title + (String.isBlank(l.ContentDocument.FileExtension) ? '' : '.' + l.ContentDocument.FileExtension);
    }

    static AuraHandledException error(String msg) {
        AuraHandledException e = new AuraHandledException(msg);
        e.setMessage(msg);
        return e;
    }
}
