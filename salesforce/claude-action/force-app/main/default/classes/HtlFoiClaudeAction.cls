/**
 * בקשות חופש מידע מתוך Claude: פעולה אחת (Invocable) שהקונקטור של Salesforce ב-claude.ai קורא לה
 * דרך /services/data/vXX.X/actions/custom/apex/HtlFoiClaudeAction (הקונקטור חוסם Apex REST).
 *
 * פעולות (action):
 *   templates        – רשימת התבניות בתיקייה HTL_FOI_Requests ואילו שדות כל אחת דורשת.
 *   preview          – בקשה חדשה לרשות אחת: הנמענים, הנושא והמייל הממוזג. לא נשמר ולא נשלח דבר. מחזיר token.
 *   send             – שליחת הבקשה שהוצגה. דורש את ה-token של התצוגה המקדימה לאותם נתונים בדיוק.
 *                      השליחה עצמה היא HtlBulkRequestController.submit לרשות אחת (Case + מייל מתוך ה-Case).
 *   followup_preview – תזכורת (08) או התראה לפני עתירה (09) מתוך ה-Case של הבקשה המקורית. מחזיר token.
 *   followup_send    – שליחת התזכורת או ההתראה שהוצגה.
 *   status           – מצב בקשה: לפי caseRef (Id או מספר Case) או לפי bulkRequestId שהחזירה send.
 *
 * רק foi@htl.org.il ו-zomer@octopus.org.il שולחים (HtlBulkRequestController.SENDERS). תצוגה מקדימה וסטטוס פתוחים לכל משתמש.
 */
public with sharing class HtlFoiClaudeAction {

    static final String FOLLOWUP_FIELD = 'Case.Authority_Ref__c';
    static final Integer MAX_EMAILS = 10;

    public class Input {
        @InvocableVariable(label='action' description='templates | preview | send | followup_preview | followup_send | status' required=true)
        public String action;
        @InvocableVariable(label='accountId' description='הרשות (Account) – לבקשה חדשה')
        public String accountId;
        @InvocableVariable(label='template' description='מספר התבנית ("01".."09"), שמה, DeveloperName או Id')
        public String template;
        @InvocableVariable(label='subject' description='נושא הבקשה בלי "בקשת חופש מידע - ". ריק = נגזר מנושא התבנית')
        public String subject;
        @InvocableVariable(label='body' description='נוסח הבקשה (Description). חובה בתבנית 01')
        public String body;
        @InvocableVariable(label='period' description='תקופת הבקשה (HTL_Period__c). חובה בתבניות 02, 03, 05, 06, 07')
        public String period;
        @InvocableVariable(label='detail' description='בעלי התפקידים (Detail_R__c). חובה בתבנית 04')
        public String detail;
        @InvocableVariable(label='caseRef' description='Id או מספר Case – לתזכורת, להתראה ולסטטוס')
        public String caseRef;
        @InvocableVariable(label='bulkRequestId' description='המזהה שהחזירה send – לסטטוס')
        public String bulkRequestId;
        @InvocableVariable(label='testAddress' description='שליחת ניסיון: המייל נשלח רק לכתובת הזו')
        public String testAddress;
        @InvocableVariable(label='bcc' description='עותק מוסתר לתיבת השולח: foi@htl.org.il להצלחה, הכתובת של השולח לאחרים (ברירת מחדל: כן)')
        public Boolean bcc;
        @InvocableVariable(label='token' description='ה-token שהחזירה התצוגה המקדימה – חובה לשליחה')
        public String token;
    }

    public class Output {
        @InvocableVariable public Boolean ok;
        @InvocableVariable public String message;
        @InvocableVariable public String sender;
        @InvocableVariable public Boolean canSend;
        @InvocableVariable public String fromAddress;
        @InvocableVariable public String authority;
        @InvocableVariable public String toAddresses;
        @InvocableVariable public String subject;
        @InvocableVariable public String text;
        @InvocableVariable public String html;
        @InvocableVariable public String token;
        @InvocableVariable public String caseId;
        @InvocableVariable public String caseNumber;
        @InvocableVariable public String bulkRequestId;
        @InvocableVariable public String attachments;
        @InvocableVariable public String data;
    }

    @InvocableMethod(label='HTL FOI - Claude' description='בקשות חופש מידע של הצלחה מתוך Claude: תבניות, תצוגה מקדימה, שליחה, תזכורת/התראה וסטטוס')
    public static List<Output> run(List<Input> inputs) {
        List<Output> out = new List<Output>();
        for (Input i : inputs) {
            Output o = new Output();
            o.sender = UserInfo.getUserName();
            o.canSend = HtlBulkRequestController.canSend();
            try {
                String a = i.action == null ? '' : i.action.trim().toLowerCase();
                if (a == 'templates') templates(o);
                else if (a == 'preview') preview(i, o, false);
                else if (a == 'send') preview(i, o, true);
                else if (a == 'followup_preview') followup(i, o, false);
                else if (a == 'followup_send') followup(i, o, true);
                else if (a == 'status') status(i, o);
                else throw new FoiException('פעולה לא מוכרת: "' + i.action + '".');
                o.ok = true;
            } catch (Exception e) {
                o.ok = false;
                o.message = e.getMessage();
            }
            out.add(o);
        }
        return out;
    }

    // ---------- תבניות ----------

    static void templates(Output o) {
        List<Map<String, Object>> rows = new List<Map<String, Object>>();
        for (EmailTemplate t : allTemplates()) {
            String src = source(t);
            rows.add(new Map<String, Object>{
                'id' => t.Id, 'name' => t.Name, 'developerName' => t.DeveloperName, 'subject' => t.Subject,
                'folder' => t.Folder.Name,
                'needsPeriod' => src.contains('Case.HTL_Period__c'),
                'needsDetail' => src.contains('Case.Detail_R__c'),
                'needsBody' => src.contains('Case.Description'),
                'followup' => src.contains(FOLLOWUP_FIELD)
            });
        }
        o.data = JSON.serialize(rows);
        o.message = rows.size() + ' תבניות.';
    }

    // ---------- בקשה חדשה ----------

    static void preview(Input i, Output o, Boolean sending) {
        if (String.isBlank(i.accountId)) throw new FoiException('חסר accountId (הרשות).');
        EmailTemplate t = template(i.template);
        if (source(t).contains(FOLLOWUP_FIELD)) {
            throw new FoiException('התבנית "' + t.Name + '" שייכת לבקשה קיימת. השתמשו ב-followup_preview עם caseRef.');
        }
        HtlBulkRequestController.Request req = new HtlBulkRequestController.Request();
        req.accountIds = new List<Id>{ (Id) i.accountId.trim() };
        req.templateId = t.Id;
        req.period = i.period;
        req.detail = i.detail;
        req.body = i.body;
        req.subject = String.isNotBlank(i.subject) ? i.subject.trim() : defaultSubject(t, i);
        req.bcc = i.bcc != false;
        req.testAddress = String.isBlank(i.testAddress) ? null : i.testAddress.trim();
        // המסמכים שמקושרים לתבנית (אישור ניהול תקין, ייפוי כח, תעודת שינוי שם). renderStoredEmailTemplate לא מצרף אותם
        Map<Id, String> docs = new Files().ofTemplate(t.Id);
        req.contentDocumentIds = new List<Id>(docs.keySet());

        HtlBulkRequestController.Preview p = HtlBulkRequestController.previewOf(req);
        o.authority = p.sampleAuthority;
        o.toAddresses = req.testAddress != null ? req.testAddress + ' (ניסיון; במקום ' + p.sampleTo + ')' : p.sampleTo;
        o.subject = p.subject;
        o.fromAddress = p.fromAddress;
        o.html = p.sampleHtml;
        o.text = plain(p.sampleHtml);
        o.attachments = String.join(docs.values(), '\n');
        o.token = token(new List<String>{ 'new', req.accountIds[0], t.Id, req.subject, req.body, req.period, req.detail, req.testAddress, String.valueOf(req.bcc) });

        if (p.recipients.isEmpty() && req.testAddress == null) {
            o.message = 'לרשות "' + p.sampleAuthority + '" אין כתובת ממונה ב-Salesforce. אי אפשר לשלוח עד שיתווסף Contact עם מייל.';
            if (sending) throw new FoiException(o.message);
            return;
        }
        if (!sending) {
            o.message = 'תצוגה מקדימה בלבד. לא נשמר ולא נשלח דבר.' + (o.canSend ? '' : ' המשתמש ' + o.sender + ' אינו מורשה לשלוח.');
            return;
        }
        checkToken(i.token, o.token);
        Id bulkId = HtlBulkRequestController.submit(req);
        o.bulkRequestId = bulkId;
        o.message = 'הבקשה נכנסה לשליחה. ה-Case נוצר והמייל יוצא תוך כדקה. בדקו עם action=status ו-bulkRequestId.';
    }

    /** נושא התבנית, ממוזג בתקופה / בבעלי התפקידים, בלי הקידומת "בקשת חופש מידע - ". */
    static String defaultSubject(EmailTemplate t, Input i) {
        String s = t.Subject == null ? '' : t.Subject;
        s = s.replace('{{{Case.HTL_Period__c}}}', i.period == null ? '' : i.period.trim())
             .replace('{{{Case.Detail_R__c}}}', i.detail == null ? '' : i.detail.trim());
        if (s.contains('{{{')) throw new FoiException('חסר נושא לבקשה (subject).');
        return s.removeStart(HtlBulkRequestController.SUBJECT_PREFIX).trim();
    }

    // ---------- תזכורת והתראה לפני עתירה ----------

    static void followup(Input i, Output o, Boolean sending) {
        Case c = findCase(i.caseRef);
        EmailTemplate t = template(String.isBlank(i.template) ? '08' : i.template);
        if (!source(t).contains(FOLLOWUP_FIELD)) {
            throw new FoiException('התבנית "' + t.Name + '" היא בקשה חדשה, לא תזכורת או התראה.');
        }
        List<String> to = new List<String>();
        if (String.isNotBlank(c.ContactEmail)) to.add(c.ContactEmail.trim().toLowerCase());
        else if (c.AccountId != null) {
            HtlBulkRecipients.Recipient r = HtlBulkRecipients.forAccounts(new Set<Id>{ c.AccountId }).get(c.AccountId);
            if (r != null) to.addAll(r.emails);
        }
        String testAddress = String.isBlank(i.testAddress) ? null : i.testAddress.trim();
        Boolean bcc = i.bcc != false;

        Messaging.SingleEmailMessage rendered = Messaging.renderStoredEmailTemplate(t.Id, null, c.Id);
        String html = String.isNotBlank(rendered.getHtmlBody()) ? rendered.getHtmlBody() : rendered.getPlainTextBody().escapeHtml4().replace('\n', '<br/>');
        // רק תבנית של הצלחה נושאת את החתימה של הצלחה. לתבניות של שולח אחר יש חתימה משלהן
        if (!HtlBulkRequestController.isHtlSender() && t.Folder.DeveloperName == HtlBulkRequestController.TEMPLATE_FOLDER) html = HtlBulkRequestBatch.resign(html);
        html = '<div dir="rtl" style="direction:rtl;text-align:right;font-family:Arial,sans-serif">' + html + '</div>';

        o.caseId = c.Id;
        o.caseNumber = c.CaseNumber;
        o.authority = c.Account == null ? null : c.Account.Name;
        o.toAddresses = testAddress != null ? testAddress + ' (ניסיון; במקום ' + String.join(to, ', ') + ')' : String.join(to, ', ');
        o.subject = rendered.getSubject();
        o.fromAddress = HtlBulkRequestController.canSend()
            ? (HtlBulkRequestController.isHtlSender() && HtlBulkRequestController.orgWideId() != null ? HtlBulkRequestController.HTL_FROM : UserInfo.getUserEmail())
            : null;
        o.html = html;
        o.text = plain(html);
        o.token = token(new List<String>{ 'followup', c.Id, t.Id, testAddress, String.valueOf(bcc), o.subject, o.text });
        if (html.contains('{{{')) throw new FoiException('התבנית לא מוזגה במלואה. אין לשלוח.');
        if (to.isEmpty() && testAddress == null) throw new FoiException('ל-Case ' + c.CaseNumber + ' אין כתובת ממונה (Contact עם מייל).');
        if (!sending) {
            o.message = 'תצוגה מקדימה בלבד. לא נשלח דבר.' + (String.isBlank(c.Authority_Ref__c) ? ' שימו לב: מספר הפנייה ברשות (Authority_Ref__c) ריק.' : '');
            return;
        }
        if (!HtlBulkRequestController.canSend()) {
            throw new FoiException('השליחה מותרת רק למשתמשים foi@htl.org.il ו-zomer@octopus.org.il. המשתמש הנוכחי: ' + UserInfo.getUserName());
        }
        checkToken(i.token, o.token);
        Messaging.reserveSingleEmailCapacity(1);

        Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
        m.setSubject(o.subject);
        m.setHtmlBody(html);
        m.setPlainTextBody(o.text);
        m.setToAddresses(testAddress != null ? new List<String>{ testAddress } : to);
        // הצלחה: עותק ל-foi@ (חוזר ל-Email-to-Case). שולח אחר: עותק לתיבה שלו, כמו בשליחה הרוחבית
        if (bcc) m.setBccAddresses(new List<String>{ HtlBulkRequestController.isHtlSender() ? HtlBulkRequestBatch.HTL_BCC : UserInfo.getUserEmail() });
        m.setWhatId(c.Id);
        m.setSaveAsActivity(true);
        m.setUseSignature(false);
        m.setCharset('UTF-8');
        Id fromId = HtlBulkRequestController.isHtlSender() ? HtlBulkRequestController.orgWideId() : null;
        if (fromId != null) m.setOrgWideEmailAddressId(fromId);

        String before = c.Status;
        Messaging.SendEmailResult r = Messaging.sendEmail(new List<Messaging.SingleEmailMessage>{ m }, false)[0];
        if (!r.isSuccess()) throw new FoiException('השליחה נכשלה: ' + r.getErrors()[0].getMessage());
        // מייל יוצא מתוך Case מעביר אותו ל-Pending. הנתב כבר קבע סטטוס משלו, ולכן מחזירים רק את ההעברה של הפלטפורמה
        Case after = [SELECT Status FROM Case WHERE Id = :c.Id];
        if (after.Status == 'Pending' && before != 'Pending') update new Case(Id = c.Id, Status = before);
        o.message = 'נשלח מתוך Case ' + c.CaseNumber + ' אל ' + String.join(m.getToAddresses(), ', ') + '.';
    }

    // ---------- סטטוס ----------

    static final List<String> STATUS_FIELDS = new List<String>{
        'CaseNumber', 'Subject', 'Subject_R__c', 'Status', 'RecordType.DeveloperName', 'Owner.Name', 'CreatedDate',
        'Account.Name', 'Contact.Name', 'ContactEmail', 'HTL_Period__c', 'Detail_R__c', 'Authority_Ref__c',
        'Request_d__c', 'EB_d__c', 'EC_d__c', 'ETA_d__c', 'ETC_d__c', 'HTL_3P_Accepted_d__c', 'HTL_Legal_Deadline__c',
        'HTL_Email_Type__c', 'IsClosed', 'ClosedDate'
    };

    static void status(Input i, Output o) {
        Map<String, Object> d = new Map<String, Object>();
        Id caseId;
        if (String.isNotBlank(i.bulkRequestId)) {
            HTL_Bulk_Request__c br = [SELECT Id, Name, Status__c, Sent_Count__c, Failed_Count__c, Missing_Email__c, Errors__c
                                      FROM HTL_Bulk_Request__c WHERE Id = :i.bulkRequestId.trim()];
            d.put('send', new Map<String, Object>{
                'name' => br.Name, 'status' => br.Status__c, 'sent' => br.Sent_Count__c, 'failed' => br.Failed_Count__c,
                'missingEmail' => br.Missing_Email__c, 'errors' => br.Errors__c
            });
            for (Case c : [SELECT Id FROM Case WHERE HTL_Bulk_Request__c = :br.Id ORDER BY CreatedDate LIMIT 1]) caseId = c.Id;
            o.bulkRequestId = br.Id;
            if (caseId == null) {
                o.data = JSON.serialize(d);
                o.message = br.Status__c == 'בשליחה' ? 'עדיין בשליחה. נסו שוב בעוד רגע.' : 'לא נוצר Case. ' + (br.Errors__c == null ? '' : br.Errors__c);
                return;
            }
        } else {
            caseId = findCase(i.caseRef).Id;
        }

        List<String> fields = new List<String>{ 'Id' };
        Map<String, Schema.SObjectField> caseFields = Schema.SObjectType.Case.fields.getMap();
        for (String f : STATUS_FIELDS) {
            String root = f.contains('.') ? (f.substringBefore('.').endsWith('__r') ? f.substringBefore('.').replace('__r', '__c') : f.substringBefore('.') + 'Id') : f;
            Schema.SObjectField sf = caseFields.get(root.toLowerCase());
            if (sf != null && sf.getDescribe().isAccessible()) fields.add(f);
        }
        Case c = Database.query('SELECT ' + String.join(fields, ', ') + ' FROM Case WHERE Id = :caseId');
        Map<String, Object> cm = new Map<String, Object>();
        for (String f : fields) {
            Object v = f.contains('.') ? (c.getSObject(f.substringBefore('.')) == null ? null : c.getSObject(f.substringBefore('.')).get(f.substringAfter('.'))) : c.get(f);
            if (v != null) cm.put(f, v);
        }
        d.put('case', cm);

        List<Map<String, Object>> emails = new List<Map<String, Object>>();
        for (EmailMessage e : [SELECT MessageDate, Incoming, FromAddress, ToAddress, Subject FROM EmailMessage
                               WHERE ParentId = :caseId OR RelatedToId = :caseId ORDER BY MessageDate DESC LIMIT :MAX_EMAILS]) {
            emails.add(new Map<String, Object>{ 'date' => e.MessageDate, 'incoming' => e.Incoming, 'from' => e.FromAddress, 'to' => e.ToAddress, 'subject' => e.Subject });
        }
        d.put('emails', emails);
        // תשובות שהנתב קישר לבקשה נשמרות כ-Case בן (ParentId)
        List<Map<String, Object>> replies = new List<Map<String, Object>>();
        for (Case r : [SELECT CaseNumber, Subject, Status, CreatedDate FROM Case WHERE ParentId = :caseId ORDER BY CreatedDate DESC LIMIT :MAX_EMAILS]) {
            replies.add(new Map<String, Object>{ 'caseNumber' => r.CaseNumber, 'subject' => r.Subject, 'status' => r.Status, 'created' => r.CreatedDate });
        }
        d.put('linkedReplies', replies);

        o.caseId = c.Id;
        o.caseNumber = (String) cm.get('CaseNumber');
        o.data = JSON.serialize(d);
        o.message = 'Case ' + o.caseNumber + ': ' + cm.get('Status') + (cm.containsKey('HTL_Legal_Deadline__c') ? ', מועד אחרון לפי החוק ' + String.valueOf(cm.get('HTL_Legal_Deadline__c')) : '') + '.';
    }

    // ---------- עזר ----------

    // כל שולח מקבל רק את תיקיות התבניות שלו, לפי המיפוי של השליחה הרוחבית (מקור אחד לשני המסלולים).
    // foi@ הוא System Administrator ורואה את כל התיקיות, ולכן מסננים לפי המיפוי ולא לפי הרשאות.
    @TestVisible
    static List<String> folders() {
        return HtlBulkRequestController.templateFolders();
    }

    static List<EmailTemplate> allTemplates() {
        List<String> fs = folders();
        List<EmailTemplate> out = new List<EmailTemplate>();
        Map<String, List<EmailTemplate>> byFolder = new Map<String, List<EmailTemplate>>();
        for (EmailTemplate t : [SELECT Id, Name, DeveloperName, Subject, HtmlValue, Body, Folder.Name, Folder.DeveloperName FROM EmailTemplate
                                WHERE IsActive = true AND Folder.DeveloperName IN :fs ORDER BY Name]) {
            if (!byFolder.containsKey(t.Folder.DeveloperName)) byFolder.put(t.Folder.DeveloperName, new List<EmailTemplate>());
            byFolder.get(t.Folder.DeveloperName).add(t);
        }
        for (String f : fs) if (byFolder.containsKey(f)) out.addAll(byFolder.get(f));
        return out;
    }

    static EmailTemplate template(String ref) {
        if (String.isBlank(ref)) throw new FoiException('חסרה תבנית (template).');
        String r = ref.trim();
        String prefix = r.length() <= 2 ? r.leftPad(2, '0') + ' ' : null;
        for (EmailTemplate t : allTemplates()) {
            String id = String.valueOf(t.Id);
            if ((r.length() >= 15 && id.startsWith(r.left(15))) || t.DeveloperName == r || t.Name == r
                || (prefix != null && t.Name.startsWith(prefix))) return t;
        }
        throw new FoiException('התבנית "' + ref + '" לא נמצאה בתיקיות התבניות של ' + UserInfo.getUserName() + ' (' + String.join(folders(), ', ') + ').');
    }

    static Case findCase(String ref) {
        if (String.isBlank(ref)) throw new FoiException('חסר caseRef (Id או מספר Case).');
        String r = ref.trim();
        List<Case> cs = r.startsWith('500')
            ? [SELECT Id, CaseNumber, Status, AccountId, Account.Name, ContactEmail, Authority_Ref__c FROM Case WHERE Id = :r]
            : [SELECT Id, CaseNumber, Status, AccountId, Account.Name, ContactEmail, Authority_Ref__c FROM Case WHERE CaseNumber = :r.leftPad(8, '0')];
        if (cs.isEmpty()) throw new FoiException('Case "' + ref + '" לא נמצא או שאין לך גישה אליו.');
        return cs[0];
    }

    static String source(EmailTemplate t) {
        return (t.HtmlValue == null ? '' : t.HtmlValue) + (t.Body == null ? '' : t.Body);
    }

    @TestVisible
    static String token(List<String> parts) {
        List<String> p = new List<String>{ String.valueOf(Date.today()), UserInfo.getUserId() };
        for (String s : parts) p.add(s == null ? '' : s.trim());
        return EncodingUtil.convertToHex(Crypto.generateDigest('SHA-256', Blob.valueOf(String.join(p, '\u001f')))).left(16);
    }

    static void checkToken(String given, String expected) {
        if (String.isBlank(given) || given.trim() != expected) {
            throw new FoiException('השליחה נחסמה: הנתונים שונים ממה שהוצג בתצוגה המקדימה (או שחסר token). הריצו preview שוב, הציגו למשתמש וקבלו אישור.');
        }
    }

    static String plain(String html) {
        if (html == null) return null;
        // stripHtmlTags מכווץ שורות חדשות, ולכן מסמנים אותן לפני ומחזירים אחרי
        String nl = '\u2063';
        return html.replaceAll('(?i)<br\\s*/?>', nl).replaceAll('(?i)</(p|li|h[1-6]|div|tr)>', nl + nl)
                   .stripHtmlTags().unescapeHtml4().replace(nl, '\n')
                   .replaceAll('[ \\t]*\n[ \\t]*', '\n').replaceAll('\n{3,}', '\n\n').trim();
    }

    /** הקבצים המקושרים לתבנית נקראים בלי sharing: התבנית משותפת, אבל הקבצים שייכים למי שהעלה אותם. */
    without sharing class Files {
        Map<Id, String> ofTemplate(Id templateId) {
            Map<Id, String> out = new Map<Id, String>();
            for (ContentDocumentLink l : [SELECT ContentDocumentId, ContentDocument.Title, ContentDocument.FileExtension
                                          FROM ContentDocumentLink WHERE LinkedEntityId = :templateId ORDER BY ContentDocument.Title]) {
                out.put(l.ContentDocumentId, l.ContentDocument.Title + (l.ContentDocument.FileExtension == null ? '' : '.' + l.ContentDocument.FileExtension));
            }
            return out;
        }
    }

    public class FoiException extends Exception {}
}
