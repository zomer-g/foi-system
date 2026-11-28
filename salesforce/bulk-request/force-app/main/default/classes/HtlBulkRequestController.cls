/**
 * בקשה רוחבית: חיפוש רשויות, תצוגה מקדימה (הרצת ניסיון שאינה יוצרת דבר) ושליחה.
 * השליחה עצמה רצה ב-HtlBulkRequestBatch: Case לכל רשות, והמייל נשלח מתוך ה-Case.
 */
public with sharing class HtlBulkRequestController {

    // תיקיית התבניות של הצלחה (נשאר לתאימות: גם HtlFoiClaudeAction משתמש בו)
    public static final String TEMPLATE_FOLDER = 'HTL_FOI_Requests';
    public static final String OCTOPUS_FOLDER = 'HTL_FOI_Octopus';
    // לכל שולח תיקיית התבניות שלו. מנהל רואה את כולן. לא סומכים על הרשאות התיקייה לבד:
    // foi@ הוא System Administrator ורואה את כל התיקיות.
    static final Map<String, List<String>> FOLDERS_BY_USER = new Map<String, List<String>>{
        'foi@htl.org.il' => new List<String>{ TEMPLATE_FOLDER },
        'zomer@octopus.org.il' => new List<String>{ OCTOPUS_FOLDER },
        'zomerg@gmail.com' => new List<String>{ TEMPLATE_FOLDER, OCTOPUS_FOLDER }
    };
    public static final String HTL_FROM = 'foi@htl.org.il';
    // רק המשתמשים האלה שולחים. כל אחד שולח בשמו: הצלחה כבקשת הצלחה, זומר כבקשת מידע שלו.
    // zomerg@gmail.com נוסף לבקשת המשתמש (3.11.2026) למרות הסיכון ש-Gmail דרך Salesforce ייכשל ב-DMARC
    public static final Set<String> SENDERS = new Set<String>{ 'foi@htl.org.il', 'zomer@octopus.org.il', 'zomerg@gmail.com' };
    public static final String PERSONAL_RT = 'requestRT';
    public static final String SUBJECT_PREFIX = 'בקשת חופש מידע - ';
    // 5,522 רשומות מייבוא שבור ב-2022, בלי שם אמיתי
    public static final String BROKEN_NAME = 'The Octopus RA';
    public static final String NO_TYPE = 'ללא סוג';
    // שדות ה-Case שתבנית קוראת וצריך למלא בטופס
    static final String F_PERIOD = 'Case.HTL_Period__c';
    static final String F_DETAIL = 'Case.Detail_R__c';
    static final String F_BODY = 'Case.Description';
    // תבניות שקוראות את מספר הפנייה של הרשות (תזכורת, התראה לפני עתירה) שייכות לבקשה קיימת, ולא מוצעות כאן
    static final String F_EXISTING = 'Case.Authority_Ref__c';
    static final Integer MAX_ROWS = 3000;

    public class Authority {
        @AuraEnabled public Id id;
        @AuraEnabled public String name;
        @AuraEnabled public String type;
        @AuraEnabled public String emails;
        @AuraEnabled public String commissioner;
        @AuraEnabled public Boolean hasEmail;
    }

    public class Option {
        @AuraEnabled public String label;
        @AuraEnabled public String value;
        // לתבניות: אילו שדות בטופס הן דורשות
        @AuraEnabled public Boolean needsPeriod;
        @AuraEnabled public Boolean needsDetail;
        @AuraEnabled public Boolean needsBody;
        // שם התיקייה המקוצר ("הצלחה" / "התמנון"), לקיבוץ ברשימת התבניות
        @AuraEnabled public String folder;
        Option(String label, String value) { this.label = label; this.value = value; }
    }

    public class Context {
        @AuraEnabled public List<Option> types = new List<Option>();
        @AuraEnabled public List<Option> templates = new List<Option>();
        @AuraEnabled public Boolean canSend;
        @AuraEnabled public String senderEmail;
        @AuraEnabled public String fromAddress;
        @AuraEnabled public String sendAs;
        @AuraEnabled public String bccAddress;
        @AuraEnabled public Integer emailsLeftToday;
    }

    public class Request {
        @AuraEnabled public List<Id> accountIds { get; set; }
        @AuraEnabled public String subject { get; set; }
        @AuraEnabled public String body { get; set; }
        @AuraEnabled public String period { get; set; }
        @AuraEnabled public String detail { get; set; }
        @AuraEnabled public String templateId { get; set; }
        @AuraEnabled public Boolean bcc { get; set; }
        @AuraEnabled public List<Id> contentDocumentIds { get; set; }
        @AuraEnabled public String testAddress { get; set; }
        // Cases קיימים (בקשה מתוזמנת): המייל יוצא מהם ולא נפתחים Cases חדשים. accountIds = הרשויות שלהם.
        @AuraEnabled public List<Id> caseIds { get; set; }
    }

    public class Preview {
        @AuraEnabled public Integer selected;
        @AuraEnabled public List<Authority> recipients = new List<Authority>();
        @AuraEnabled public List<Authority> missing = new List<Authority>();
        @AuraEnabled public String subject;
        @AuraEnabled public String sampleAuthority;
        @AuraEnabled public String sampleTo;
        @AuraEnabled public String sampleHtml;
        @AuraEnabled public Boolean canSend;
        @AuraEnabled public String fromAddress;
        @AuraEnabled public String sendAs;
        @AuraEnabled public Integer emailsLeftToday;
    }

    @AuraEnabled(cacheable=true)
    public static Context getContext() {
        Context ctx = new Context();
        for (AggregateResult ar : [SELECT Type t, COUNT(Id) n FROM Account WHERE Name != :BROKEN_NAME
                                   GROUP BY Type ORDER BY COUNT(Id) DESC]) {
            String t = (String) ar.get('t');
            Integer n = (Integer) ar.get('n');
            String value = t == null ? NO_TYPE : t;
            ctx.types.add(new Option(value + ' (' + n + ')', value));
        }
        List<EmailTemplate> ts = templates();
        Set<Id> folderIds = new Set<Id>();
        for (EmailTemplate t : ts) folderIds.add(t.FolderId);
        for (EmailTemplate t : ts) {
            Option o = templateOption(t);
            o.folder = folderShort(t.Folder.Name);
            // כשיש יותר מתיקייה אחת (מנהל), שם התיקייה לפני שם התבנית
            if (folderIds.size() > 1) o.label = folderShort(t.Folder.Name) + ' · ' + o.label;
            ctx.templates.add(o);
        }
        ctx.canSend = canSend();
        ctx.senderEmail = UserInfo.getUserEmail();
        ctx.fromAddress = fromAddress();
        ctx.sendAs = sendAs();
        ctx.bccAddress = HtlBulkRequestBatch.bccAddress();
        ctx.emailsLeftToday = emailsLeftToday();
        return ctx;
    }

    /** רשות אחת לפי Id: כשמגיעים ללשונית מכפתור "בקשה חדשה" בדף הרשות (c__accountId). */
    @AuraEnabled(cacheable=true)
    public static Authority getAuthority(Id accountId) {
        for (Account a : [SELECT Id, Name, Type FROM Account WHERE Id = :accountId]) {
            return toRow(a, HtlBulkRecipients.forAccounts(new Set<Id>{ a.Id }).get(a.Id));
        }
        return null;
    }

    @AuraEnabled(cacheable=true)
    public static List<Authority> searchAuthorities(List<String> types, String nameQuery, Boolean onlyWithEmail) {
        String soql = 'SELECT Id, Name, Type FROM Account WHERE Name != :BROKEN_NAME';
        List<String> typeValues = new List<String>();
        Boolean includeBlank = false;
        if (types != null) {
            for (String t : types) {
                if (t == NO_TYPE) includeBlank = true;
                else typeValues.add(t);
            }
        }
        if (!typeValues.isEmpty() || includeBlank) {
            soql += includeBlank ? ' AND (Type IN :typeValues OR Type = null)' : ' AND Type IN :typeValues';
        }
        String likeName;
        if (String.isNotBlank(nameQuery)) {
            likeName = '%' + nameQuery.trim() + '%';
            soql += ' AND Name LIKE :likeName';
        }
        soql += ' ORDER BY Type, Name LIMIT ' + MAX_ROWS;
        List<Account> accounts = Database.query(soql);

        Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(new Map<Id, Account>(accounts).keySet());
        List<Authority> out = new List<Authority>();
        for (Account a : accounts) {
            Authority row = toRow(a, rec.get(a.Id));
            if (onlyWithEmail == true && !row.hasEmail) continue;
            out.add(row);
        }
        return out;
    }

    /** הרצת ניסיון: מחשבת נמענים ומציגה מייל לדוגמה. לא נשמר ולא נשלח דבר. */
    @AuraEnabled
    public static Preview preview(Request req) {
        try {
            return previewOf(req);
        } catch (BulkException e) {
            throw aura(e.getMessage());
        }
    }

    /** הרצת ניסיון בלי הקשר Aura (למשל מתוך תזמון). זורקת BulkException. */
    public static Preview previewOf(Request req) {
        validate(req, false);
        Preview p = new Preview();
        List<Account> accounts = [SELECT Id, Name, Type FROM Account WHERE Id IN :req.accountIds ORDER BY Name];
        Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(new Map<Id, Account>(accounts).keySet());
        p.selected = accounts.size();
        for (Account a : accounts) {
            Authority row = toRow(a, rec.get(a.Id));
            if (row.hasEmail) p.recipients.add(row);
            else p.missing.add(row);
        }
        p.subject = subjectFor(req.subject);
        p.canSend = canSend();
        p.fromAddress = fromAddress();
        p.sendAs = sendAs();
        p.emailsLeftToday = emailsLeftToday();

        if (fromCases(req)) {
            // דוגמה מה-Case הראשון, שכבר קיים: הנושא והנוסח שלו
            Case c = [SELECT Id, AccountId, Account.Name, Subject, Description FROM Case WHERE Id = :req.caseIds[0]];
            HtlBulkRecipients.Recipient r = rec.get(c.AccountId);
            p.subject = c.Subject;
            p.sampleAuthority = c.Account == null ? null : c.Account.Name;
            p.sampleTo = r == null || r.emails.isEmpty() ? 'חסרה כתובת' : String.join(r.emails, ', ');
            p.sampleHtml = HtlBulkRequestBatch.compose(req.templateId, c.Description, c.Id, p.sampleAuthority,
                r == null ? null : String.join(r.names, ', ')).getHtmlBody();
            checkMerged(req, p.sampleHtml);
            return p;
        }
        Authority sample = !p.recipients.isEmpty() ? p.recipients[0] : (!p.missing.isEmpty() ? p.missing[0] : null);
        if (sample != null) {
            p.sampleAuthority = sample.name;
            p.sampleTo = sample.emails;
            // תבנית מתמזגת מול Case, ולכן יוצרים Case זמני ומבטלים אותו מיד
            Savepoint sp = Database.setSavepoint();
            try {
                Case c = HtlBulkRequestBatch.newCase(sample.id, rec.containsKey(sample.id) ? rec.get(sample.id).contactId : null, toRecord(req), isHtlSender());
                if (String.isNotBlank(req.templateId)) insert c;
                p.sampleHtml = HtlBulkRequestBatch.compose(req.templateId, req.body, c.Id, sample.name, sample.commissioner).getHtmlBody();
                checkMerged(req, p.sampleHtml);
            } finally {
                Database.rollback(sp);
            }
        }
        return p;
    }

    /** שליחה אמיתית. עם testAddress נשלח מייל אחד בלבד, לכתובת הזו, עבור הרשות הראשונה. */
    @AuraEnabled
    public static Id send(Request req) {
        try {
            return submit(req);
        } catch (BulkException e) {
            throw aura(e.getMessage());
        }
    }

    /**
     * שליחה בלי הקשר Aura (למשל מתוך תזמון, שרץ בשם השולח). זורקת BulkException:
     * מחוץ ל-Aura אי אפשר לזרוק AuraHandledException.
     */
    public static Id submit(Request req) {
        validate(req, true);
        Boolean existing = fromCases(req);
        List<Id> ids = new List<Id>(existing ? req.caseIds : req.accountIds);
        Boolean test = String.isNotBlank(req.testAddress);
        if (test) ids = new List<Id>{ ids[0] };
        try {
            Messaging.reserveSingleEmailCapacity(ids.size());
        } catch (Exception e) {
            throw error('אין מספיק מכסת מיילים יומית ב-Salesforce לשליחה ל-' + ids.size() + ' רשויות. נותרו היום: ' + emailsLeftToday());
        }

        HTL_Bulk_Request__c br = toRecord(req);
        br.Test_Address__c = test ? req.testAddress.trim() : null;
        br.Selected_Count__c = ids.size();
        br.Status__c = 'בשליחה';
        if (br.Template_Id__c != null) {
            for (EmailTemplate t : [SELECT Name FROM EmailTemplate WHERE Id = :req.templateId]) br.Template_Name__c = t.Name;
        }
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
        Database.executeBatch(new HtlBulkRequestBatch(br.Id, ids, versionIds, existing), HtlBulkRequestBatch.SCOPE);
        return br.Id;
    }

    // ---------- עזר ----------

    /** "foi@htl.org.il, zomer@octopus.org.il, zomerg@gmail.com" for messages */
    public static String sendersText() {
        List<String> s = new List<String>(SENDERS);
        s.sort();
        return String.join(s, ', ');
    }

    public static Boolean canSend() {
        return SENDERS.contains(UserInfo.getUserName().toLowerCase());
    }

    /** משתמש הצלחה: ה-Case שייך למשתמש הצלחה ומטופל בתהליך של הצלחה (הנתב, המועדים). אחרת: בקשת מידע של השולח עצמו. */
    public static Boolean isHtlSender() {
        return HtlEmailRouter.isOurs(UserInfo.getUserEmail());
    }

    /** הכתובת הארגונית foi@htl.org.il, רק אחרי שאומתה. */
    public static Id orgWideId() {
        for (OrgWideEmailAddress o : [SELECT Id FROM OrgWideEmailAddress WHERE Address = :HTL_FROM AND IsVerified = true LIMIT 1]) return o.Id;
        return null;
    }

    /** הכתובת שממנה ייצא המייל, או null כשאי אפשר לשלוח. */
    static String fromAddress() {
        if (!canSend()) return null;
        return isHtlSender() && orgWideId() != null ? HTL_FROM : UserInfo.getUserEmail();
    }

    static String sendAs() {
        if (!canSend()) return null;
        return isHtlSender()
            ? 'בקשה של הצלחה: Case מסוג "בקשת מידע - הצלחה" לכל רשות, בבעלות משתמש הצלחה.'
            : 'בקשה אישית שלך: Case מסוג "בקשת מידע" לכל רשות, בבעלותך. התשובות יגיעו לתיבה ' + UserInfo.getUserEmail() + ' ולא ייקלטו בסיילספורס.';
    }

    static Boolean fromCases(Request req) {
        return req.caseIds != null && !req.caseIds.isEmpty();
    }

    static HTL_Bulk_Request__c toRecord(Request req) {
        return new HTL_Bulk_Request__c(
            Subject__c = req.subject == null ? null : req.subject.trim(),
            Body__c = req.body,
            Period__c = String.isBlank(req.period) ? null : req.period.trim(),
            Detail__c = String.isBlank(req.detail) ? null : req.detail.trim(),
            Template_Id__c = String.isBlank(req.templateId) ? null : req.templateId,
            Bcc_Self__c = req.bcc == true
        );
    }

    public static String subjectFor(String subject) {
        return SUBJECT_PREFIX + (subject == null ? '' : subject.trim());
    }

    public static List<EmailTemplate> templates() {
        // FolderName אינו מסנן תבניות Lightning, ולכן מסננים לפי שם ה-API של התיקייה
        List<String> folders = templateFolders();
        List<EmailTemplate> out = new List<EmailTemplate>();
        for (EmailTemplate t : [SELECT Id, Name, HtmlValue, Body, FolderId, Folder.Name FROM EmailTemplate
                                WHERE IsActive = true AND Folder.DeveloperName IN :folders ORDER BY Folder.Name, Name]) {
            if (!source(t).contains(F_EXISTING)) out.add(t);
        }
        return out;
    }

    /** תיקיות התבניות של המשתמש הנוכחי (השולח). משתמש שאינו שולח מקבל את של הצלחה, לתצוגה בלבד. */
    public static List<String> templateFolders() {
        List<String> f = FOLDERS_BY_USER.get(UserInfo.getUserName().toLowerCase());
        return f != null ? f : new List<String>{ TEMPLATE_FOLDER };
    }

    // "בקשות חופש מידע - התמנון" → "התמנון"
    static String folderShort(String name) {
        return name != null && name.contains(' - ') ? name.substringAfterLast(' - ') : name;
    }

    static String source(EmailTemplate t) {
        return (t.HtmlValue == null ? '' : t.HtmlValue) + (t.Body == null ? '' : t.Body);
    }

    static Option templateOption(EmailTemplate t) {
        String src = source(t);
        Option o = new Option(t.Name, t.Id);
        o.needsPeriod = src.contains(F_PERIOD);
        o.needsDetail = src.contains(F_DETAIL);
        o.needsBody = src.contains(F_BODY);
        return o;
    }

    /** הרצת הניסיון נכשלת אם נשאר בתבנית שדה שלא מוזג, או שערך שהוזן בטופס לא הגיע למייל. */
    static void checkMerged(Request req, String html) {
        if (String.isBlank(req.templateId)) return;
        String text = html.stripHtmlTags().unescapeHtml4();
        List<String> lost = new List<String>();
        if (html.contains('{{{') || html.contains('{!')) lost.add('שדה מיזוג שלא מולא');
        if (String.isNotBlank(req.period) && needs(req.templateId).needsPeriod && !text.contains(req.period.trim())) lost.add('תקופת הבקשה');
        if (String.isNotBlank(req.detail) && needs(req.templateId).needsDetail && !text.contains(req.detail.trim())) lost.add('בעלי התפקידים');
        if (!lost.isEmpty()) throw error('התבנית לא מוזגה במלואה (' + String.join(lost, ', ') + '). אין לשלוח עד שזה מתוקן.');
    }

    static Boolean allowedTemplate(String templateId) {
        List<String> folders = templateFolders();
        return [SELECT COUNT() FROM EmailTemplate WHERE Id = :templateId AND Folder.DeveloperName IN :folders] > 0;
    }

    static Option needs(String templateId) {
        List<EmailTemplate> ts = [SELECT Id, Name, HtmlValue, Body FROM EmailTemplate WHERE Id = :templateId];
        if (ts.isEmpty()) throw error('התבנית שנבחרה לא נמצאה.');
        return templateOption(ts[0]);
    }

    static Integer emailsLeftToday() {
        System.OrgLimit l = OrgLimits.getMap().get('SingleEmail');
        return l == null ? null : l.getLimit() - l.getValue();
    }

    static void validate(Request req, Boolean sending) {
        if (req == null || req.accountIds == null || req.accountIds.isEmpty()) throw error('לא נבחרו רשויות.');
        if (fromCases(req)) {
            // הנושא, הנוסח ושדות התבנית כבר שמורים ב-Cases עצמם
        } else if (String.isBlank(req.subject)) {
            throw error('חסר נושא לבקשה.');
        } else if (String.isBlank(req.templateId)) {
            if (String.isBlank(req.body)) throw error('חסר נוסח הבקשה (טקסט או תבנית).');
        } else {
            Option t = needs(req.templateId);
            if (sending && !allowedTemplate(req.templateId)) {
                throw error('התבנית "' + t.label + '" אינה מהתיקייה של השולח ' + UserInfo.getUserName() + '.');
            }
            if (t.needsPeriod && String.isBlank(req.period)) throw error('התבנית "' + t.label + '" דורשת את תקופת הבקשה.');
            if (t.needsDetail && String.isBlank(req.detail)) throw error('התבנית "' + t.label + '" דורשת את בעלי התפקידים.');
            if (t.needsBody && String.isBlank(req.body)) throw error('התבנית "' + t.label + '" דורשת את נוסח הבקשה.');
        }
        if (sending && !canSend()) {
            throw error('שליחת בקשות רוחביות מותרת רק למשתמשים ' + sendersText() + '. המשתמש הנוכחי: ' + UserInfo.getUserName());
        }
        if (String.isNotBlank(req.testAddress) && !Pattern.matches('[^@\\s]+@[^@\\s]+\\.[^@\\s]+', req.testAddress.trim())) {
            throw error('כתובת הניסיון אינה תקינה.');
        }
    }

    static Authority toRow(Account a, HtlBulkRecipients.Recipient r) {
        Authority row = new Authority();
        row.id = a.Id;
        row.name = a.Name;
        row.type = a.Type;
        row.hasEmail = r != null && !r.emails.isEmpty();
        row.emails = row.hasEmail ? String.join(r.emails, ', ') : 'חסרה כתובת';
        row.commissioner = r == null ? null : String.join(r.names, ', ');
        return row;
    }

    public class BulkException extends Exception {}

    static BulkException error(String msg) {
        return new BulkException(msg);
    }

    static AuraHandledException aura(String msg) {
        AuraHandledException e = new AuraHandledException(msg);
        e.setMessage(msg);
        return e;
    }
}