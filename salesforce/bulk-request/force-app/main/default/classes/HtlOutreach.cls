/**
 * פנייה כללית לרשות או לכמה רשויות (לא בקשת חופש מידע): בקשה לפגישה, הערה, פנייה לפניות הציבור וכו'.
 * לכל רשות נפתח Case מסוג "פנייה כללית" (generalRT) עם HTL_Email_Type__c = "פנייה יזומה", כך שהנתב לא נוגע בו
 * ואין מועדים לפי החוק. הנמענים לפי תפקיד איש הקשר (HtlContactRoles). המייל נבנה כמו בבקשה הרוחבית
 * (HtlBulkRequestBatch.compose: טקסט חופשי עם {רשות} ו-{ממונה}), והרשומה המרכזת היא HTL_Bulk_Request__c עם Kind__c = general.
 * רק השולחים המורשים (HtlBulkRequestController.SENDERS) שולחים.
 */
public without sharing class HtlOutreach {

    public static final String KIND = 'general';
    public static final String GENERAL_RT = 'generalRT';
    public static final String T_OUTREACH = HtlEmailRouter.T_OUTREACH;

    public class Request {
        public List<Id> accountIds;
        public String subject;
        public String body;
        // תפקיד הנמענים (HTL_Contact_Role__c), או "all". ריק = הממונה על חופש המידע
        public String recipientRole;
        public Boolean bcc;
        public List<Id> contentDocumentIds;
        public String testAddress;
    }

    /** הרצת ניסיון: נמענים ומייל לדוגמה. לא נשמר ולא נשלח דבר. */
    public static HtlBulkRequestController.Preview preview(Request req) {
        validate(req, false);
        String role = role(req);
        HtlBulkRequestController.Preview p = new HtlBulkRequestController.Preview();
        List<Account> accounts = [SELECT Id, Name, Type FROM Account WHERE Id IN :req.accountIds ORDER BY Name];
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlContactRoles.forAccounts(new Map<Id, Account>(accounts).keySet(), role);
        p.selected = accounts.size();
        for (Account a : accounts) {
            HtlBulkRequestController.Authority row = toRow(a, rec.get(a.Id));
            if (row.hasEmail) p.recipients.add(row);
            else p.missing.add(row);
        }
        p.subject = req.subject.trim();
        p.canSend = HtlBulkRequestController.canSend();
        p.fromAddress = p.canSend ? (HtlBulkRequestController.isHtlSender() && HtlBulkRequestController.orgWideId() != null
            ? HtlBulkRequestController.HTL_FROM : UserInfo.getUserEmail()) : null;
        p.sendAs = p.canSend ? 'פנייה כללית (לא בקשת מידע): Case מסוג "פנייה כללית" לכל רשות, בלי מועדים לפי החוק. נמענים: '
            + (role == HtlContactRoles.ALL ? 'כל אנשי הקשר' : role) + '.' : null;
        HtlBulkRequestController.Authority sample = !p.recipients.isEmpty() ? p.recipients[0] : (!p.missing.isEmpty() ? p.missing[0] : null);
        if (sample != null) {
            p.sampleAuthority = sample.name;
            p.sampleTo = sample.emails;
            p.sampleHtml = HtlBulkRequestBatch.compose(null, req.body, null, sample.name, sample.commissioner).getHtmlBody();
        }
        return p;
    }

    /** שליחה אמיתית. עם testAddress נשלח מייל אחד בלבד, לכתובת הזו, עבור הרשות הראשונה. */
    public static Id submit(Request req) {
        validate(req, true);
        List<Id> ids = new List<Id>(req.accountIds);
        Boolean test = String.isNotBlank(req.testAddress);
        if (test) ids = new List<Id>{ ids[0] };
        try {
            Messaging.reserveSingleEmailCapacity(ids.size());
        } catch (Exception e) {
            throw new HtlBulkRequestController.BulkException('אין מספיק מכסת מיילים יומית ב-Salesforce לשליחה ל-' + ids.size() + ' רשויות.');
        }
        HTL_Bulk_Request__c br = new HTL_Bulk_Request__c(
            Subject__c = req.subject.trim(),
            Body__c = req.body,
            Bcc_Self__c = req.bcc == true,
            Kind__c = KIND,
            Recipient_Role__c = role(req),
            Test_Address__c = test ? req.testAddress.trim() : null,
            Selected_Count__c = ids.size(),
            Status__c = 'בשליחה'
        );
        insert br;
        List<Id> versionIds = new List<Id>();
        if (req.contentDocumentIds != null && !req.contentDocumentIds.isEmpty()) {
            List<ContentDocumentLink> links = new List<ContentDocumentLink>();
            for (Id docId : req.contentDocumentIds) {
                links.add(new ContentDocumentLink(ContentDocumentId = docId, LinkedEntityId = br.Id, ShareType = 'V'));
            }
            insert links;
            for (ContentVersion v : [SELECT Id FROM ContentVersion WHERE ContentDocumentId IN :req.contentDocumentIds AND IsLatest = true]) {
                versionIds.add(v.Id);
            }
        }
        Database.executeBatch(new HtlOutreachBatch(br.Id, ids, versionIds), HtlBulkRequestBatch.SCOPE);
        return br.Id;
    }

    /** ה-Case של פנייה כללית לרשות אחת. */
    public static Case newCase(Id accountId, Id contactId, HTL_Bulk_Request__c br, Boolean htl) {
        return new Case(
            OwnerId = htl ? HtlEmailRouter.htlUserId() : UserInfo.getUserId(),
            RecordTypeId = Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get(GENERAL_RT).getRecordTypeId(),
            Status = HtlBulkRequestBatch.PERSONAL_SENT,
            HTL_Email_Type__c = T_OUTREACH,
            Origin = 'Request',
            AccountId = accountId,
            ContactId = contactId,
            Subject = br.Subject__c.left(255),
            Subject_R__c = br.Subject__c.left(255),
            Description = br.Body__c,
            HTL_Bulk_Request__c = br.Id
        );
    }

    static String role(Request req) {
        return String.isBlank(req.recipientRole) ? HtlContactRoles.COMMISSIONER : req.recipientRole.trim();
    }

    static void validate(Request req, Boolean sending) {
        if (req == null || req.accountIds == null || req.accountIds.isEmpty()) throw error('לא נבחרו רשויות.');
        if (String.isBlank(req.subject)) throw error('חסר נושא לפנייה.');
        if (String.isBlank(req.body)) throw error('חסר נוסח הפנייה.');
        String r = role(req);
        if (r != HtlContactRoles.ALL && !HtlContactRoles.roles().contains(r)) throw error('תפקיד נמענים לא מוכר: ' + r);
        if (sending && !HtlBulkRequestController.canSend()) {
            throw error('שליחה מותרת רק למשתמשים ' + HtlBulkRequestController.sendersText() + '. המשתמש הנוכחי: ' + UserInfo.getUserName());
        }
        if (String.isNotBlank(req.testAddress) && !Pattern.matches('[^@\\s]+@[^@\\s]+\\.[^@\\s]+', req.testAddress.trim())) {
            throw error('כתובת הניסיון אינה תקינה.');
        }
    }

    static HtlBulkRequestController.Authority toRow(Account a, HtlBulkRecipients.Recipient r) {
        HtlBulkRequestController.Authority row = new HtlBulkRequestController.Authority();
        row.id = a.Id;
        row.name = a.Name;
        row.type = a.Type;
        row.hasEmail = r != null && !r.emails.isEmpty();
        row.emails = row.hasEmail ? String.join(r.emails, ', ') : 'חסרה כתובת';
        row.commissioner = r == null ? null : String.join(r.names, ', ');
        return row;
    }

    static HtlBulkRequestController.BulkException error(String msg) {
        HtlBulkRequestController.BulkException e = new HtlBulkRequestController.BulkException(msg);
        e.setMessage(msg);
        return e;
    }
}
