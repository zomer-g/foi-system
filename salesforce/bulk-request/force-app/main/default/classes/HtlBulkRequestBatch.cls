/**
 * שולח בקשה רוחבית: לכל רשות נפתח Case של הצלחה, והמייל נשלח מתוכו (setWhatId + saveAsActivity),
 * כך שה-EmailMessage נשמר על ה-Case והנתב HtlEmailRouter מזהה אותו כבקשה.
 * רשות בלי כתובת ממונה מדולגת ונרשמת ב"רשויות ללא כתובת". Case שהמייל שלו נכשל נמחק.
 * משתמש הצלחה: Case של הצלחה, והמייל יוצא מהכתובת הארגונית foi@htl.org.il כשהיא מאומתת.
 * משתמש אחר: בקשת מידע רגילה בבעלותו, והמייל יוצא מהכתובת שלו.
 * מצב Cases קיימים (fromCases, לבקשות מתוזמנות): לא נפתח Case חדש. המייל יוצא מה-Case עצמו,
 * עם הנושא והתיאור שלו והקבצים שמצורפים אליו. Case שנכשל או שאין לו כתובת נשאר כמו שהיה.
 */
public without sharing class HtlBulkRequestBatch implements Database.Batchable<Id>, Database.Stateful {

    public static final Integer SCOPE = 20;
    public static final String HTL_BCC = 'foi@htl.org.il';

    /** עותק BCC לשולח: משתמש הצלחה מקבל ל-foi@htl.org.il, משתמש אחר (התמנון) לכתובת שלו. */
    public static String bccAddress() {
        return HtlBulkRequestController.isHtlSender() ? HTL_BCC : UserInfo.getUserEmail();
    }

    // מצייני מקום בנוסח ובתבנית
    public static final String PH_AUTHORITY = '{רשות}';
    public static final String PH_COMMISSIONER = '{ממונה}';
    public static final String PH_TEXT = '{טקסט_הבקשה}';
    // סטטוס בקשת מידע אישית אחרי שליחה (כמו שליחה רגילה)
    public static final String PERSONAL_SENT = 'New';

    final Id bulkId;
    final List<Id> accountIds;
    final List<Id> versionIds;
    final Boolean fromCases;
    Integer sent = 0;
    Integer failed = 0;
    List<String> missing = new List<String>();
    List<String> errors = new List<String>();

    public HtlBulkRequestBatch(Id bulkId, List<Id> accountIds, List<Id> versionIds) {
        this(bulkId, accountIds, versionIds, false);
    }

    /** fromCases: ה-Ids הם Cases קיימים ולא רשויות. */
    public HtlBulkRequestBatch(Id bulkId, List<Id> ids, List<Id> versionIds, Boolean fromCases) {
        this.bulkId = bulkId;
        this.accountIds = ids;
        this.versionIds = versionIds == null ? new List<Id>() : versionIds;
        this.fromCases = fromCases == true;
    }

    public Iterable<Id> start(Database.BatchableContext bc) {
        return accountIds;
    }

    public void execute(Database.BatchableContext bc, List<Id> scope) {
        HTL_Bulk_Request__c br = [SELECT Id, Subject__c, Body__c, Period__c, Detail__c, Template_Id__c, Bcc_Self__c, Test_Address__c
                                  FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        Boolean htl = HtlBulkRequestController.isHtlSender();
        Id fromId = htl ? HtlBulkRequestController.orgWideId() : null;
        if (fromCases) {
            sendExisting(scope, br, fromId);
            return;
        }
        Map<Id, Account> accounts = new Map<Id, Account>([SELECT Id, Name FROM Account WHERE Id IN :scope]);
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(accounts.keySet());
        Boolean test = String.isNotBlank(br.Test_Address__c);

        List<Case> cases = new List<Case>();
        for (Id accId : scope) {
            Account a = accounts.get(accId);
            if (a == null) continue;
            HtlBulkRecipients.Recipient r = rec.get(accId);
            if (!test && (r == null || r.emails.isEmpty())) {
                missing.add(a.Name);
                continue;
            }
            cases.add(newCase(accId, r == null ? null : r.contactId, br, htl));
        }
        if (cases.isEmpty()) return;

        List<Case> created = new List<Case>();
        Database.SaveResult[] srs = Database.insert(cases, false);
        for (Integer i = 0; i < srs.size(); i++) {
            if (srs[i].isSuccess()) created.add(cases[i]);
            else {
                failed++;
                errors.add(accounts.get(cases[i].AccountId).Name + ': ' + srs[i].getErrors()[0].getMessage());
            }
        }

        List<Messaging.SingleEmailMessage> msgs = new List<Messaging.SingleEmailMessage>();
        for (Case c : created) {
            HtlBulkRecipients.Recipient r = rec.get(c.AccountId);
            String names = r == null ? null : String.join(r.names, ', ');
            Messaging.SingleEmailMessage m = compose(br.Template_Id__c, br.Body__c, c.Id, accounts.get(c.AccountId).Name, names);
            m.setSubject(c.Subject);
            m.setToAddresses(test ? new List<String>{ br.Test_Address__c } : r.emails);
            if (br.Bcc_Self__c) m.setBccAddresses(new List<String>{ bccAddress() });
            m.setWhatId(c.Id);
            m.setSaveAsActivity(true);
            m.setUseSignature(false);
            if (fromId != null) m.setOrgWideEmailAddressId(fromId);
            m.setCharset('UTF-8');
            if (!versionIds.isEmpty()) m.setEntityAttachments(versionIds);
            msgs.add(m);
        }

        List<Case> toDelete = new List<Case>();
        // מייל יוצא מתוך Case מעביר אותו אוטומטית ל-Pending, ולכן מחזירים לסטטוס שהיה לפני השליחה
        Map<Id, Case> before = new Map<Id, Case>([SELECT Id, Status FROM Case WHERE Id IN :created]);
        List<Case> restore = new List<Case>();
        Messaging.SendEmailResult[] results = Messaging.sendEmail(msgs, false);
        for (Integer i = 0; i < results.size(); i++) {
            Case c = created[i];
            if (results[i].isSuccess()) {
                sent++;
                restore.add(new Case(Id = c.Id, Status = before.get(c.Id).Status));
            } else {
                failed++;
                errors.add(accounts.get(c.AccountId).Name + ': ' + results[i].getErrors()[0].getMessage());
                toDelete.add(new Case(Id = c.Id));
            }
        }
        if (!restore.isEmpty()) Database.update(restore, false);
        if (!toDelete.isEmpty()) Database.delete(toDelete, false);
    }

    /**
     * שליחה מ-Cases שכבר קיימים (נפתחו בסטטוס "מתוזמנת"). הנוסח הוא Description של ה-Case,
     * הנושא הוא Subject שלו, והקבצים: קבצי הבקשה ועוד הקבצים שמקושרים ל-Case.
     * אחרי שליחה מוצלחת: הסטטוס הרגיל אחרי שליחה (הצלחה: נשלחה, אחרת New) ותאריך הבקשה היום.
     * בשליחת ניסיון ה-Case חוזר לסטטוס שהיה לו.
     */
    void sendExisting(List<Id> scope, HTL_Bulk_Request__c br, Id fromId) {
        Boolean test = String.isNotBlank(br.Test_Address__c);
        Map<Id, Case> cases = new Map<Id, Case>([SELECT Id, AccountId, Account.Name, Subject, Description, Status, RecordTypeId
                                                 FROM Case WHERE Id IN :scope]);
        Set<Id> accIds = new Set<Id>();
        for (Case c : cases.values()) if (c.AccountId != null) accIds.add(c.AccountId);
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(accIds);

        // קבצים שמקושרים לכל Case (הגרסה האחרונה)
        Map<Id, List<Id>> caseFiles = new Map<Id, List<Id>>();
        Map<Id, Id> docToCase = new Map<Id, Id>();
        for (ContentDocumentLink l : [SELECT ContentDocumentId, LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN :cases.keySet()]) {
            docToCase.put(l.ContentDocumentId, l.LinkedEntityId);
        }
        if (!docToCase.isEmpty()) {
            for (ContentVersion v : [SELECT Id, ContentDocumentId FROM ContentVersion WHERE ContentDocumentId IN :docToCase.keySet() AND IsLatest = true]) {
                Id caseId = docToCase.get(v.ContentDocumentId);
                if (!caseFiles.containsKey(caseId)) caseFiles.put(caseId, new List<Id>());
                caseFiles.get(caseId).add(v.Id);
            }
        }

        List<Case> sending = new List<Case>();
        List<Messaging.SingleEmailMessage> msgs = new List<Messaging.SingleEmailMessage>();
        for (Id caseId : scope) {
            Case c = cases.get(caseId);
            if (c == null) continue;
            String name = c.Account == null ? '' : c.Account.Name;
            HtlBulkRecipients.Recipient r = rec.get(c.AccountId);
            if (!test && (r == null || r.emails.isEmpty())) {
                missing.add(name);
                continue;
            }
            String names = r == null ? null : String.join(r.names, ', ');
            Messaging.SingleEmailMessage m = compose(br.Template_Id__c, c.Description, c.Id, name, names);
            m.setSubject(c.Subject);
            m.setToAddresses(test ? new List<String>{ br.Test_Address__c } : r.emails);
            if (br.Bcc_Self__c) m.setBccAddresses(new List<String>{ bccAddress() });
            // מייל ניסיון לא נרשם על ה-Case: אחרת הנתב רואה בו בקשה שנשלחה וקובע לה תאריך בקשה ומועד
            if (!test) m.setWhatId(c.Id);
            m.setSaveAsActivity(!test);
            m.setUseSignature(false);
            if (fromId != null) m.setOrgWideEmailAddressId(fromId);
            m.setCharset('UTF-8');
            List<Id> files = new List<Id>(versionIds);
            if (caseFiles.containsKey(c.Id)) files.addAll(caseFiles.get(c.Id));
            if (!files.isEmpty()) m.setEntityAttachments(files);
            sending.add(c);
            msgs.add(m);
        }
        if (msgs.isEmpty()) return;

        Id htlRt = HtlEmailRouter.htlRecordTypeId();
        List<Case> updates = new List<Case>();
        Messaging.SendEmailResult[] results = Messaging.sendEmail(msgs, false);
        for (Integer i = 0; i < results.size(); i++) {
            Case c = sending[i];
            String name = c.Account == null ? '' : c.Account.Name;
            if (results[i].isSuccess()) {
                sent++;
                // ניסיון: המייל לא נרשם על ה-Case, ולכן ה-Case לא משתנה בכלל
                if (!test) {
                    updates.add(new Case(
                        Id = c.Id,
                        Status = c.RecordTypeId == htlRt ? HtlEmailRouter.S_SENT : PERSONAL_SENT,
                        Request_d__c = Date.today(),
                        HTL_Bulk_Request__c = bulkId));
                }
            } else {
                failed++;
                errors.add(name + ': ' + results[i].getErrors()[0].getMessage());
            }
        }
        if (!updates.isEmpty()) {
            Database.SaveResult[] srs = Database.update(updates, false);
            for (Integer i = 0; i < srs.size(); i++) {
                if (!srs[i].isSuccess()) errors.add(updates[i].Id + ': ' + srs[i].getErrors()[0].getMessage());
            }
        }
    }

    public void finish(Database.BatchableContext bc) {
        String status = failed == 0 ? 'נשלחה' : (sent == 0 ? 'נכשלה' : 'נשלחה חלקית');
        update new HTL_Bulk_Request__c(
            Id = bulkId,
            Status__c = status,
            Sent_Count__c = sent,
            Failed_Count__c = failed,
            Missing_Email_Count__c = missing.size(),
            Missing_Email__c = String.join(missing, '\n').left(131072),
            Errors__c = String.join(errors, '\n').left(131072)
        );
    }

    // ---------- בניית ה-Case והמייל ----------

    /**
     * משתמש הצלחה: Case שהאוטומציה הקיימת (נתב, מועדים, משימות איחור) מזהה כבקשה של הצלחה.
     * אחרת: בקשת מידע רגילה בבעלות השולח, מחוץ לתהליך של הצלחה (הנתב מטפל רק ב-Case של משתמש הצלחה).
     * התבניות קוראות את שדות הבקשה (Subject_R__c, Description, HTL_Period__c, Detail_R__c) ואת הממונה (ContactId).
     */
    public static Case newCase(Id accountId, Id contactId, HTL_Bulk_Request__c br, Boolean htl) {
        Case c = new Case(Request_d__c = Date.today(), Origin = 'Request');
        if (htl) {
            c.OwnerId = HtlEmailRouter.htlUserId();
            c.RecordTypeId = HtlEmailRouter.htlRecordTypeId();
            c.Status = HtlEmailRouter.S_SENT;
            c.HTL_Email_Type__c = HtlEmailRouter.T_REQUEST;
        } else {
            c.OwnerId = UserInfo.getUserId();
            c.RecordTypeId = Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get(HtlBulkRequestController.PERSONAL_RT).getRecordTypeId();
        }
        c.AccountId = accountId;
        c.ContactId = contactId;
        c.Subject = HtlBulkRequestController.subjectFor(br.Subject__c).left(255);
        c.Subject_R__c = br.Subject__c == null ? null : br.Subject__c.trim().left(255);
        c.Description = br.Body__c;
        c.HTL_Period__c = br.Period__c;
        c.Detail_R__c = br.Detail__c;
        c.HTL_Bulk_Request__c = br.Id;
        return c;
    }

    /** גוף המייל: התבנית (ממוזגת מול ה-Case) או הטקסט החופשי, אחרי החלפת מצייני המקום. */
    public static Messaging.SingleEmailMessage compose(String templateId, String body, Id caseId, String authority, String commissioner) {
        String textHtml = toHtml(body);
        String html;
        String plain;
        if (String.isNotBlank(templateId)) {
            Messaging.SingleEmailMessage t = Messaging.renderStoredEmailTemplate(templateId, null, caseId);
            html = String.isNotBlank(t.getHtmlBody()) ? t.getHtmlBody() : toHtml(t.getPlainTextBody());
            html = html.replace(PH_TEXT, textHtml);
            // רק תבניות הצלחה חתומות בשם הצלחה; לתבניות של שולח אחר (התמנון) יש חתימה משלהן
            if (!HtlBulkRequestController.isHtlSender() && isHtlTemplate(templateId)) html = resign(html);
        } else {
            html = textHtml;
        }
        html = fill(html, authority.escapeHtml4(), commissioner == null ? '' : commissioner.escapeHtml4());
        plain = toPlain(html);

        Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
        m.setHtmlBody('<div dir="rtl" style="direction:rtl;text-align:right;font-family:Arial,sans-serif">' + html + '</div>');
        m.setPlainTextBody(plain);
        return m;
    }

    /**
     * החלק הטקסטואלי של המייל (מוצג בציר הפעילות ובתוכנות מייל שמעדיפות טקסט).
     * לא stripHtmlTags: הוא מכווץ את כל מעברי השורה לפסקה אחת.
     */
    public static String toPlain(String html) {
        if (String.isBlank(html)) return '';
        // מעברי שורה בקוד ה-HTML עצמו אינם מעברי שורה בתצוגה
        String t = html.replace('\r', ' ').replace('\n', ' ');
        t = t.replaceAll('(?i)<br\\s*/?>', '\n');
        t = t.replaceAll('(?i)</(p|div|h[1-6]|tr|table|ul|ol)>', '\n\n');
        t = t.replaceAll('(?i)<li[^>]*>', '\n• ');
        t = t.replaceAll('(?i)<a\\s[^>]*href="([^"]+)"[^>]*>([^<]*)</a>', '$2 ($1)');
        t = t.replaceAll('<[^>]+>', '');
        t = t.unescapeHtml4().replace(' ', ' ');
        List<String> lines = new List<String>();
        for (String line : t.split('\n', -1)) lines.add(line.normalizeSpace());
        t = String.join(lines, '\n');
        while (t.contains('\n\n\n')) t = t.replace('\n\n\n', '\n\n');
        return t.trim();
    }

    // החתימה של הצלחה בתבניות (כפי שנבנו ב-29.10)
    static final String SIGN_START = '<p>בברכה,</p>';
    static final String HTL_PHONE = '05Y-YYYYYYY';

    /**
     * משתמש שאינו של הצלחה שולח את התבנית בשמו: החתימה, כתובת המענה והטלפון מוחלפים בשלו.
     * החתימה היא שדה Signature של המשתמש, ואם הוא ריק: שם | מייל | טלפון.
     */
    public static String resign(String html) {
        User u = [SELECT Name, Email, MobilePhone, Phone, Signature FROM User WHERE Id = :UserInfo.getUserId()];
        String phone = String.isNotBlank(u.MobilePhone) ? u.MobilePhone : u.Phone;
        Integer i = html.lastIndexOf(SIGN_START);
        if (i >= 0) {
            Integer close = html.indexOf('</div>', i);
            String sig = String.isNotBlank(u.Signature)
                ? toHtml(u.Signature)
                : (u.Name + ' | ' + u.Email + (String.isBlank(phone) ? '' : ' | ' + phone)).escapeHtml4();
            html = html.left(i) + SIGN_START + '<p>' + sig + '</p>' + (close < 0 ? '' : html.substring(close));
        }
        html = html.replace(HtlBulkRequestController.HTL_FROM + ' בלבד', u.Email.escapeHtml4() + ' בלבד');
        return String.isBlank(phone)
            ? html.replaceAll('<p>[^<]*' + HTL_PHONE + '\\.</p>', '')
            : html.replace(HTL_PHONE, phone.escapeHtml4());
    }

    static Map<String, Boolean> htlTemplate = new Map<String, Boolean>();

    static Boolean isHtlTemplate(String templateId) {
        if (!htlTemplate.containsKey(templateId)) {
            htlTemplate.put(templateId, [SELECT COUNT() FROM EmailTemplate WHERE Id = :templateId
                                         AND Folder.DeveloperName = :HtlBulkRequestController.TEMPLATE_FOLDER] > 0);
        }
        return htlTemplate.get(templateId);
    }

    static String fill(String s, String authority, String commissioner) {
        return s.replace(PH_AUTHORITY, authority).replace(PH_COMMISSIONER, commissioner);
    }

    static String toHtml(String text) {
        if (String.isBlank(text)) return '';
        return text.escapeHtml4().replace('\r\n', '\n').replace('\n', '<br/>');
    }
}