/**
 * שיוך ידני של מענה לבקשה (הפעולה "שיוך לבקשה" בתיק): בחירת הבקשה וסוג המסמך.
 * מעדכן את התאריכים והסטטוס של הבקשה באותם כללים שהנתב האוטומטי משתמש בהם.
 */
public with sharing class HtlManualLink {

    public class Option {
        @AuraEnabled public String value;
        @AuraEnabled public String label;
        Option(String v, String l) { value = v; label = l; }
    }

    public class RequestRow {
        @AuraEnabled public Id id;
        @AuraEnabled public String caseNumber;
        @AuraEnabled public String subject;
        @AuraEnabled public String account;
        @AuraEnabled public Date requestDate;
        @AuraEnabled public String status;
        @AuraEnabled public Boolean suggested = false;
    }

    public class Context {
        @AuraEnabled public String suggestedType;
        @AuraEnabled public Date messageDate;
        @AuraEnabled public String fromAddress;
        @AuraEnabled public String subject;
        @AuraEnabled public Id currentParentId;
        @AuraEnabled public String currentParentNumber;
        @AuraEnabled public String detectedType;
        @AuraEnabled public String detectedBy;
        @AuraEnabled public Boolean isLinked = false;
        @AuraEnabled public List<Option> types;
        @AuraEnabled public List<RequestRow> requests;
    }

    static final List<String> TYPES = new List<String>{
        HtlEmailRouter.T_RECEIPT, HtlEmailRouter.T_EXT_B, HtlEmailRouter.T_EXT_C, HtlEmailRouter.T_THIRD,
        HtlEmailRouter.T_THIRD_ACCEPT, HtlEmailRouter.T_THIRD_REJECT, HtlEmailRouter.T_CLARIFY,
        HtlEmailRouter.T_DECISION, HtlEmailRouter.T_OTHER
    };

    static EmailMessage firstIncoming(Id caseId) {
        List<EmailMessage> ms = [SELECT Subject, FromAddress, ToAddress, CcAddress, TextBody, HtmlBody, MessageDate, Incoming
                                 FROM EmailMessage WHERE ParentId = :caseId ORDER BY Incoming DESC, MessageDate ASC LIMIT 1];
        return ms.isEmpty() ? null : ms[0];
    }

    // בקשות שאפשר לשייך אליהן: של אותו בעלים, לפי חיפוש, ובראש הרשימה הבקשות מאותה רשות/דומיין
    @AuraEnabled
    public static Context load(Id replyId, String term) {
        Case reply = [SELECT Id, OwnerId, AccountId, ParentId, Parent.CaseNumber, Subject, HTL_Email_Type__c, HTL_Link_Method__c
                      FROM Case WHERE Id = :replyId];
        EmailMessage e = firstIncoming(replyId);
        Context ctx = new Context();
        ctx.currentParentId = reply.ParentId;
        ctx.currentParentNumber = reply.ParentId != null ? reply.Parent.CaseNumber : null;
        ctx.isLinked = reply.ParentId != null;
        ctx.subject = e != null ? e.Subject : reply.Subject;
        ctx.fromAddress = e != null ? e.FromAddress : null;
        ctx.messageDate = e != null && e.MessageDate != null ? e.MessageDate.date() : Date.today();
        String guessed = e != null ? HtlEmailRouter.classifyFull(e) : HtlEmailRouter.T_OTHER;
        // מה שהמערכת קבעה (או מה שנקבע ידנית קודם); אם אין - מה שהיא מזהה עכשיו
        ctx.detectedType = String.isNotBlank(reply.HTL_Email_Type__c) ? reply.HTL_Email_Type__c : guessed;
        ctx.detectedBy = reply.HTL_Link_Method__c == 'manual' ? 'נקבע ידנית' : 'זוהה אוטומטית';
        ctx.suggestedType = TYPES.contains(ctx.detectedType) ? ctx.detectedType
            : (TYPES.contains(guessed) ? guessed : HtlEmailRouter.T_DECISION);
        ctx.types = new List<Option>();
        for (String t : TYPES) ctx.types.add(new Option(t, t));
        ctx.requests = search(reply, term, e);
        // הבקשה שהמענה כבר משויך אליה תמיד מופיעה ברשימה, בראשה
        if (reply.ParentId != null) {
            Integer at = -1;
            for (Integer i = 0; i < ctx.requests.size(); i++) if (ctx.requests[i].id == reply.ParentId) at = i;
            RequestRow cur;
            if (at >= 0) cur = ctx.requests.remove(at);
            else {
                Case p = [SELECT Id, CaseNumber, Subject, Account.Name, Request_d__c, Status FROM Case WHERE Id = :reply.ParentId];
                cur = new RequestRow();
                cur.id = p.Id;
                cur.caseNumber = p.CaseNumber;
                cur.subject = p.Subject;
                cur.account = p.Account != null ? p.Account.Name : null;
                cur.requestDate = p.Request_d__c;
                cur.status = p.Status;
            }
            cur.suggested = true;
            if (ctx.requests.isEmpty()) ctx.requests.add(cur); else ctx.requests.add(0, cur);
        }
        return ctx;
    }

    // מבטל את מה שהסיווג הקודם של המענה מילא בבקשה: רק אם התאריך בבקשה הוא תאריך המייל הזה
    // ואין מענה אחר מאותו סוג שמגבה אותו. אחר כך הסטטוס מחושב מחדש מהתאריכים שנשארו.
    static void undoPrevious(Case reply, Date mailDate) {
        String f = HtlEmailRouter.DATE_FIELD_OF.get(reply.HTL_Email_Type__c);
        if (reply.ParentId == null || f == null || mailDate == null) return;
        Case p = [SELECT Id, RecordTypeId, Status, Receipt_d__c, EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c
                  FROM Case WHERE Id = :reply.ParentId];
        Integer backers = [SELECT COUNT() FROM Case WHERE ParentId = :reply.ParentId AND Id != :reply.Id
                           AND HTL_Email_Type__c = :reply.HTL_Email_Type__c];
        // שיוך ידני קודם יכול היה לקבוע תאריך אחר מתאריך המייל, ולכן אצלו לא משווים תאריכים
        Boolean sameDate = (Date) p.get(f) == mailDate || reply.HTL_Link_Method__c == 'manual';
        if (backers > 0 || p.get(f) == null || !sameDate) return;
        p.put(f, null);
        HtlEmailRouter.rederiveStatus(p, p.RecordTypeId == HtlEmailRouter.htlRecordTypeId());
        update p;
    }

    static List<RequestRow> search(Case reply, String term, EmailMessage e) {
        Id htlRt = HtlEmailRouter.htlRecordTypeId();
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        List<Id> rts = new List<Id>{ htlRt, reqRt };
        Id owner = reply.OwnerId;
        String pat = String.isBlank(term) ? null : '%' + String.escapeSingleQuotes(term.trim()) + '%';
        List<Case> rows;
        if (pat == null) {
            rows = [SELECT Id, CaseNumber, Subject, Account.Name, AccountId, Request_d__c, Status, OwnerId,
                           (SELECT ToAddress, CcAddress FROM EmailMessages ORDER BY MessageDate LIMIT 2)
                    FROM Case
                    WHERE OwnerId = :owner AND ParentId = null AND Id != :reply.Id AND Request_d__c != null
                      AND RecordTypeId IN :rts
                    ORDER BY Request_d__c DESC LIMIT 60];
        } else {
            rows = [SELECT Id, CaseNumber, Subject, Account.Name, AccountId, Request_d__c, Status, OwnerId,
                           (SELECT ToAddress, CcAddress FROM EmailMessages ORDER BY MessageDate LIMIT 2)
                    FROM Case
                    WHERE OwnerId = :owner AND ParentId = null AND Id != :reply.Id
                      AND RecordTypeId IN :rts
                      AND (Subject LIKE :pat OR CaseNumber LIKE :pat OR Account.Name LIKE :pat OR Authority_Ref__c LIKE :pat)
                    ORDER BY Request_d__c DESC NULLS LAST LIMIT 60];
        }
        String fromDomain = e == null ? null : HtlEmailRouter.domainOf(e.FromAddress);
        List<RequestRow> suggested = new List<RequestRow>(), rest = new List<RequestRow>();
        for (Case c : rows) {
            RequestRow r = new RequestRow();
            r.id = c.Id;
            r.caseNumber = c.CaseNumber;
            r.subject = c.Subject;
            r.account = c.Account != null ? c.Account.Name : null;
            r.requestDate = c.Request_d__c;
            r.status = c.Status;
            Boolean sameAccount = reply.AccountId != null && c.AccountId == reply.AccountId;
            Boolean sameDomain = false;
            if (fromDomain != null) {
                for (EmailMessage m : c.EmailMessages) {
                    Set<String> ds = HtlEmailRouter.domainsOf(m.ToAddress + ';' + m.CcAddress);
                    for (String d : ds) if (d == fromDomain || d.endsWith('.' + fromDomain) || fromDomain.endsWith('.' + d)) sameDomain = true;
                }
            }
            r.suggested = sameAccount || sameDomain;
            if (r.suggested) suggested.add(r); else rest.add(r);
        }
        suggested.addAll(rest);
        return suggested;
    }

    @AuraEnabled
    public static List<RequestRow> find(Id replyId, String term) {
        Case reply = [SELECT Id, OwnerId, AccountId FROM Case WHERE Id = :replyId];
        return search(reply, term, firstIncoming(replyId));
    }

    @AuraEnabled
    public static String link(Id replyId, Id requestId, String docType, Date docDate) {
        if (replyId == requestId) throw new AuraHandledException('אי אפשר לשייך תיק לעצמו.');
        if (!TYPES.contains(docType)) throw new AuraHandledException('סוג מסמך לא מוכר: ' + docType);
        Case target = [SELECT Id, ParentId FROM Case WHERE Id = :requestId];
        if (target.ParentId != null) throw new AuraHandledException('התיק שנבחר הוא מענה בעצמו. בחרו את הבקשה המקורית.');
        Date d = docDate != null ? docDate : Date.today();
        EmailMessage e = firstIncoming(replyId);
        String ref = e != null ? HtlEmailRouter.extractRef(e.Subject) : null;

        // המענה כבר משויך: אם הסוג או הבקשה משתנים, קודם מבטלים את מה שהסיווג הקודם מילא
        Case before = [SELECT Id, ParentId, HTL_Email_Type__c, HTL_Link_Method__c FROM Case WHERE Id = :replyId];
        if (before.ParentId != null && (before.ParentId != requestId || before.HTL_Email_Type__c != docType)) {
            undoPrevious(before, e != null && e.MessageDate != null ? e.MessageDate.date() : null);
        }
        Case req = [SELECT Id, OwnerId, RecordTypeId, Subject, Status, IsClosed, ParentId, close_reason__c, Authority_Ref__c,
                           Request_d__c, Receipt_d__c, EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c
                    FROM Case WHERE Id = :requestId];

        Boolean htlProcess = req.RecordTypeId == HtlEmailRouter.htlRecordTypeId();
        if (htlProcess) HtlEmailRouter.applyToRequest(req, docType, d, ref);
        else HtlEmailRouter.applyToZomerRequest(req, docType, d, ref);

        Case reply = new Case(Id = replyId, ParentId = requestId, HTL_Email_Type__c = docType,
                              HTL_Link_Method__c = 'manual', Status = HtlEmailRouter.S_LINKED);
        if (htlProcess) reply.RecordTypeId = req.RecordTypeId;
        update req;
        update reply;
        return req.Id;
    }
}
