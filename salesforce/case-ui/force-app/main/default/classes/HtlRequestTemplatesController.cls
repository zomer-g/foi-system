/**
 * Backs the LWC htlRequestTemplates on the FOI request page: one button per template in the
 * Case owner's template folder. A click renders the template against the request and opens the
 * standard email composer with the result, so the user reviews it before sending.
 */
public with sharing class HtlRequestTemplatesController {

    // each sender has a template folder; a Case owned by anyone else (the admin) shows all of them
    public static final Map<String, String> FOLDER_BY_OWNER = new Map<String, String>{
        'foi@htl.org.il' => 'HTL_FOI_Requests',
        'zomer@octopus.org.il' => 'HTL_FOI_Octopus'
    };

    // Case fields the templates read, with the label shown when one is empty
    static final Map<String, String> NEEDS = new Map<String, String>{
        'Subject_R__c' => 'נושא הבקשה',
        'HTL_Period__c' => 'תקופת הבקשה',
        'Detail_R__c' => 'תיאור הבקשה',
        'Authority_Ref__c' => 'מספר פנייה ברשות',
        'ContactId' => 'ממונה (Contact)'
    };

    // after the request went out, only the follow-up templates (reminder, pre-petition) are offered
    static final List<String> FOLLOW_UP_SUFFIXES = new List<String>{ '_Reminder', '_PrePetition' };

    public class Tpl {
        @AuraEnabled public Id id;
        @AuraEnabled public String label;
        @AuraEnabled public String folder;
    }

    public class Panel {
        @AuraEnabled public Boolean sent;
        @AuraEnabled public List<Tpl> templates = new List<Tpl>();
        // a Case created by a bulk schedule waits for its run date: no templates, show the schedule instead
        @AuraEnabled public Boolean scheduled = false;
        @AuraEnabled public Datetime scheduledAt;
        @AuraEnabled public Id scheduleId;
    }

    public static final String STATUS_SCHEDULED = 'מתוזמנת';
    // fields of the bulk-schedule project, read dynamically so this class doesn't depend on its deploy order
    static final String F_SCHEDULE = 'HTL_Bulk_Schedule__c';
    static final String F_SEND_AT = 'HTL_Scheduled_Send__c';

    public class Draft {
        @AuraEnabled public String subject;
        @AuraEnabled public String htmlBody;
        @AuraEnabled public String toAddress;
        @AuraEnabled public List<String> missing = new List<String>();
    }

    /** Before the request is sent: every template. After it (an outgoing email, a request date, or a linked reply): follow-ups only. */
    @AuraEnabled
    public static Panel panel(Id caseId) {
        Id rootId = root(caseId);
        Map<String, Schema.SObjectField> fields = Case.SObjectType.getDescribe().fields.getMap();
        String soql = 'SELECT Status, Request_d__c, Owner.Username'
            + (fields.containsKey(F_SCHEDULE) ? ', ' + F_SCHEDULE : '')
            + (fields.containsKey(F_SEND_AT) ? ', ' + F_SEND_AT : '')
            + ' FROM Case WHERE Id = :rootId';
        Case c = Database.query(soql);
        Panel p = new Panel();
        if (applySchedule(c, p)) return p;
        p.sent = rootId != caseId || c.Request_d__c != null
            || [SELECT COUNT() FROM EmailMessage WHERE ParentId = :rootId AND Incoming = false] > 0;
        Set<String> folders = folders(c.Owner?.Username);
        for (EmailTemplate t : [SELECT Id, Name, DeveloperName, Folder.Name FROM EmailTemplate
                                WHERE Folder.DeveloperName IN :folders AND IsActive = true
                                ORDER BY Folder.Name, Name]) {
            if (p.sent && !isFollowUp(t.DeveloperName)) continue;
            Tpl x = new Tpl();
            x.id = t.Id;
            x.label = t.Name.replaceFirst('^\\d+\\s*-\\s*', '');
            x.folder = t.Folder.Name;
            p.templates.add(x);
        }
        return p;
    }

    @TestVisible
    static Set<String> folders(String ownerUsername) {
        String own = ownerUsername == null ? null : FOLDER_BY_OWNER.get(ownerUsername.toLowerCase());
        return own != null ? new Set<String>{ own } : new Set<String>(FOLDER_BY_OWNER.values());
    }

    static Boolean isFollowUp(String developerName) {
        for (String suffix : FOLLOW_UP_SUFFIXES) {
            if (developerName.endsWith(suffix)) return true;
        }
        return false;
    }

    @TestVisible
    static Boolean applySchedule(Case c, Panel p) {
        if (c.Status != STATUS_SCHEDULED) return false;
        p.scheduled = true;
        p.sent = false;
        Map<String, Object> values = c.getPopulatedFieldsAsMap();
        p.scheduleId = (Id) values.get(F_SCHEDULE);
        p.scheduledAt = (Datetime) values.get(F_SEND_AT);
        return true;
    }

    @AuraEnabled
    public static Draft render(Id caseId, Id templateId) {
        try {
            Id rootId = root(caseId);
            Case c = [SELECT Subject_R__c, HTL_Period__c, Detail_R__c, Authority_Ref__c, ContactId, Contact.Email
                      FROM Case WHERE Id = :rootId];
            EmailTemplate t = [SELECT HtmlValue, Subject FROM EmailTemplate WHERE Id = :templateId];

            Draft d = new Draft();
            String source = (t.HtmlValue == null ? '' : t.HtmlValue) + (t.Subject == null ? '' : t.Subject);
            for (String f : NEEDS.keySet()) {
                Boolean used = f == 'ContactId' ? source.contains('HTL_Commissioner_Name__c') : source.contains(f);
                if (used && c.get(f) == null) d.missing.add(NEEDS.get(f));
            }

            Messaging.SingleEmailMessage m = Messaging.renderStoredEmailTemplate(templateId, null, rootId);
            String html = String.isNotBlank(m.getHtmlBody())
                ? m.getHtmlBody()
                : String.valueOf(m.getPlainTextBody()).escapeHtml4().replace('\n', '<br/>');
            if (!HtlBulkRequestController.isHtlSender()) html = HtlBulkRequestBatch.resign(html);
            d.htmlBody = '<div dir="rtl" style="direction:rtl;text-align:right;font-family:Arial,sans-serif">' + html + '</div>';
            d.subject = m.getSubject();
            d.toAddress = c.Contact?.Email;
            return d;
        } catch (Exception e) {
            throw new AuraHandledException('לא ניתן להכין את המייל מהתבנית: ' + e.getMessage());
        }
    }

    // A linked reply (child Case) sends on behalf of its request
    static Id root(Id caseId) {
        Id cur = caseId;
        for (Integer i = 0; i < 5; i++) {
            Case c = [SELECT ParentId FROM Case WHERE Id = :cur];
            if (c.ParentId == null) return cur;
            cur = c.ParentId;
        }
        return cur;
    }
}
