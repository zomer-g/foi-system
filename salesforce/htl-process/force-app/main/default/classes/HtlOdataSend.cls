// הכפתור "מידע לעם": מייל חדש מהתיק אל התיבה הייעודית באתר מידע לעם (odata.org.il),
// עם כותרת הבקשה והקבצים המצורפים. האתר מצמיד לכל כתובת שולח תיבה משלה, ולכן
// התיבה נלקחת מהשדה ODATA-MAIL (HTL_Odata_Inbox__c) של המשתמש ששולח, והארגון באתר מ-ODATA-ORG (HTL_Odata_Org__c).
// "מידע לעם API" עושה את אותו הדבר בלי מייל: השירות foi-commissioners-sync ב-xhostd מעלה את הקבצים לאתר.
// אין סוד משותף: prepareUpload כותב לתיק בקשה חד-פעמית (HTL_Odata_Job__c), ו-upload שולח לשירות רק את מזהה התיק
// והקוד. השירות קורא את הבקשה מסיילספורס בעצמו, ובודק אותה מול המשתמש שכתב אותה.
// אפשר לצרף גם את ההודעה האחרונה מהרשות כ-PDF, כי באתר נשמרים רק קבצים ומענה שכתוב בגוף המייל היה הולך לאיבוד.
public with sharing class HtlOdataSend {

    // מגבלת הקבצים המצורפים במייל יוצא מסיילספורס
    public static final Long MAX_BYTES = 25L * 1024 * 1024;
    @TestVisible static final String UPLOAD_URL = 'https://foi-zomerg.xhostd.app/sync/odata/upload';
    static final Pattern INLINE_IMAGE = Pattern.compile('(?i)^(image|outlook|logo)[-_ ]?\\d*$');
    static final Set<String> IMAGE_EXT = new Set<String>{ 'png', 'jpg', 'jpeg', 'gif', 'bmp' };
    static final Pattern PREFIX = Pattern.compile('(?i)^\\s*((re|fw|fwd|השב|הועבר|תשובה)\\s*:\\s*)+');
    static final Pattern FOI_PREFIX = Pattern.compile('^\\s*בקשת חופש מידע\\s*[-–:]\\s*');

    public class FileRow {
        @AuraEnabled public Id versionId;
        @AuraEnabled public String title;
        @AuraEnabled public String extension;
        @AuraEnabled public Integer size;
        @AuraEnabled public String sizeLabel;
        @AuraEnabled public String source;
        // מסומן מראש: לא תמונת חתימה ולא קובץ ששלחנו בעצמנו לרשות
        @AuraEnabled public Boolean preselected;
        @AuraEnabled public Datetime added;
    }

    public class MessageRow {
        @AuraEnabled public Id id;
        @AuraEnabled public String label;
        @AuraEnabled public Boolean incoming;
    }

    public class Context {
        @AuraEnabled public String toAddress;
        @AuraEnabled public String fromAddress;
        @AuraEnabled public String subject;
        @AuraEnabled public String org;
        @AuraEnabled public Datetime sentAt;
        // כל ההודעות בתיק ובמענים שלו, החדשה קודם. messageId: ברירת המחדל לבחירה (ההודעה האחרונה מהרשות, או האחרונה בכלל)
        @AuraEnabled public List<MessageRow> messages = new List<MessageRow>();
        @AuraEnabled public Id messageId;
        @AuraEnabled public Boolean suggestMessagePdf = false;
        @AuraEnabled public String datasetId;
        @AuraEnabled public List<FileRow> files = new List<FileRow>();
        @AuraEnabled public List<String> warnings = new List<String>();
        @AuraEnabled public Integer maxBytes = (Integer) MAX_BYTES;
    }

    @AuraEnabled
    public static Context load(Id caseId) {
        Case c = getCase(caseId);
        Context ctx = new Context();
        User me = me();
        ctx.toAddress = String.isBlank(me.HTL_Odata_Inbox__c) ? null : me.HTL_Odata_Inbox__c.trim();
        ctx.org = me.HTL_Odata_Org__c;
        ctx.fromAddress = UserInfo.getUserEmail();
        ctx.subject = subjectOf(c);
        ctx.sentAt = c.HTL_Odata_Sent__c;
        ctx.datasetId = requestOf(c).HTL_Odata_Dataset__c;
        ctx.files = files(caseId);
        Id lastIncoming;
        for (EmailMessage m : messages(caseId)) {
            MessageRow r = new MessageRow();
            r.id = m.Id;
            r.incoming = m.Incoming;
            r.label = (m.Incoming ? 'נכנס' : 'יוצא') + ' · ' + m.MessageDate.format('dd/MM/yyyy', 'Asia/Jerusalem')
                + ' · ' + (m.Subject == null ? '' : m.Subject);
            ctx.messages.add(r);
            if (m.Incoming && lastIncoming == null) lastIncoming = m.Id;
        }
        if (!ctx.messages.isEmpty()) {
            ctx.messageId = lastIncoming != null ? lastIncoming : ctx.messages[0].id;
            // יש הודעה מהרשות ואין קובץ מענה (רק תמונות חתימה או קבצים שלנו): כנראה שהמענה כתוב בגוף ההודעה
            Boolean anyAnswerFile = false;
            for (FileRow f : ctx.files) if (f.preselected) anyAnswerFile = true;
            ctx.suggestMessagePdf = lastIncoming != null && !anyAnswerFile;
        }
        if (ctx.toAddress == null) ctx.warnings.add('בכרטיס המשתמש שלך לא מולא השדה ODATA-MAIL (הכתובת הייעודית במידע לעם).');
        if (ctx.files.isEmpty() && ctx.messages.isEmpty()) ctx.warnings.add('אין בתיק קבצים או הודעות.');
        return ctx;
    }

    @AuraEnabled
    public static Datetime send(Id caseId, List<Id> versionIds, String subject, Id messageId) {
        getCase(caseId);
        User me = me();
        String toAddress = String.isBlank(me.HTL_Odata_Inbox__c) ? null : me.HTL_Odata_Inbox__c.trim();
        if (toAddress == null) fail('בכרטיס המשתמש שלך לא מולא השדה ODATA-MAIL.');
        if (String.isBlank(subject)) fail('חסרה כותרת.');
        versionIds = versionIds == null ? new List<Id>() : new List<Id>(versionIds);
        if (versionIds.isEmpty() && messageId == null) fail('לא נבחרו קבצים.');

        versionIds = chosenFiles(caseId, versionIds, messageId);

        subject = subject.trim();
        Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
        m.setToAddresses(new List<String>{ toAddress });
        m.setSubject(subject);
        m.setPlainTextBody(subject);
        m.setEntityAttachments(versionIds);
        m.setSaveAsActivity(false);
        m.setUseSignature(false);
        List<Messaging.SendEmailResult> res;
        try {
            res = Messaging.sendEmail(new List<Messaging.Email>{ m }, false);
        } catch (Exception e) {
            fail('השליחה נכשלה: ' + e.getMessage());
        }
        if (!res[0].isSuccess()) fail('השליחה נכשלה: ' + res[0].getErrors()[0].getMessage());

        // רישום המייל היוצא בתיק עם הקבצים, בלי להפעיל את נתב המיילים
        Datetime now = Datetime.now();
        Boolean was = HtlEmailRouter.disabled;
        HtlEmailRouter.disabled = true;
        try {
            EmailMessage out = new EmailMessage(ParentId = caseId, Incoming = false, Status = '3', MessageDate = now,
                FromAddress = UserInfo.getUserEmail(), FromName = UserInfo.getName(), ToAddress = toAddress,
                Subject = subject, TextBody = subject);
            insert out;
            List<ContentDocumentLink> links = new List<ContentDocumentLink>();
            for (ContentVersion v : [SELECT ContentDocumentId FROM ContentVersion WHERE Id IN :versionIds]) {
                links.add(new ContentDocumentLink(LinkedEntityId = out.Id, ContentDocumentId = v.ContentDocumentId, ShareType = 'V'));
            }
            insert links;
            update new Case(Id = caseId, HTL_Odata_Sent__c = now);
        } finally {
            HtlEmailRouter.disabled = was;
        }
        return now;
    }

    // שלב 1 של "מידע לעם API": בדיקות, PDF של ההודעה אם נבחר, וכתיבת בקשה חד-פעמית לתיק. מחזיר את הקוד.
    // נפרד מ-upload כי אחרי כתיבה לתיק אי אפשר לפנות לשירות חיצוני באותה טרנזקציה.
    @AuraEnabled
    public static String prepareUpload(Id caseId, List<Id> versionIds, String subject, Id messageId, Boolean isPublic,
                                       String notes) {
        Case c = getCase(caseId);
        User me = me();
        if (String.isBlank(me.HTL_Odata_Org__c)) fail('בכרטיס המשתמש שלך לא מולא השדה ODATA-ORG.');
        if (String.isBlank(subject)) fail('חסרה כותרת.');
        versionIds = versionIds == null ? new List<Id>() : new List<Id>(versionIds);
        if (versionIds.isEmpty() && messageId == null) fail('לא נבחרו קבצים.');
        versionIds = chosenFiles(caseId, versionIds, messageId);

        String nonce = EncodingUtil.convertToHex(Crypto.generateAesKey(128));
        Map<String, Object> job = new Map<String, Object>{
            'nonce' => nonce,
            'caseId' => caseId,
            'userId' => UserInfo.getUserId(),
            'subject' => subject.trim(),
            'versionIds' => versionIds,
            'datasetId' => requestOf(c).HTL_Odata_Dataset__c,
            // פרטי כברירת מחדל; פומבי רק אחרי שהמשתמש אישר אזהרה בחלון
            'isPublic' => isPublic == true,
            // תיאור הדאטהסט באתר; ריק = לא משנים תיאור קיים
            'notes' => String.isBlank(notes) ? null : notes.trim().left(5000),
            'ts' => Datetime.now().formatGmt('yyyy-MM-dd\'T\'HH:mm:ss\'Z\'')
        };
        update new Case(Id = caseId, HTL_Odata_Job__c = JSON.serialize(job));
        return nonce;
    }

    public class UploadResult {
        @AuraEnabled public String datasetUrl;
        @AuraEnabled public Boolean created;
        @AuraEnabled public Integer files;
        @AuraEnabled public Boolean isPrivate;
        @AuraEnabled public String error;
    }

    // שלב 2: השירות מעלה את הקבצים, ואז שומרים בבקשה את מזהה הדאטהסט כדי שמענה הבא יתווסף אליו
    @AuraEnabled
    public static UploadResult upload(Id caseId, String nonce) {
        Case c = getCase(caseId);
        HttpRequest req = new HttpRequest();
        req.setEndpoint(UPLOAD_URL);
        req.setMethod('POST');
        req.setHeader('Content-Type', 'application/json');
        req.setTimeout(120000);
        req.setBody(JSON.serialize(new Map<String, Object>{ 'caseId' => caseId, 'nonce' => nonce }));
        HttpResponse res;
        try {
            res = new Http().send(req);
        } catch (Exception e) {
            fail('אין חיבור לשירות ההעלאה: ' + e.getMessage());
        }
        Map<String, Object> body;
        try {
            body = (Map<String, Object>) JSON.deserializeUntyped(res.getBody());
        } catch (Exception e) {
            fail('תשובה לא צפויה משירות ההעלאה (' + res.getStatusCode() + ').');
        }
        Case request = requestOf(c);
        String datasetId = (String) body.get('datasetId');
        String datasetUrl = (String) body.get('datasetUrl');
        // גם בכישלון באמצע: דאטהסט שכבר נוצר נשמר, כדי שניסיון חוזר יוסיף אליו ולא יפתח עוד אחד.
        // לכן כישלון מוחזר כתוצאה ולא כחריגה, שהייתה מבטלת גם את השמירה הזו
        Case keep = new Case(Id = request.Id);
        Boolean changed = false;
        if (String.isNotBlank(datasetId) && datasetId != request.HTL_Odata_Dataset__c) {
            keep.HTL_Odata_Dataset__c = datasetId;
            changed = true;
        }
        // הקישור לדאטהסט, לכפתור "פתיחה במידע לעם" בתיק
        if (linkChanges(request.odata_link__c, datasetUrl)) {
            keep.odata_link__c = datasetUrl;
            changed = true;
        }
        if (changed) update keep;
        UploadResult r = new UploadResult();
        if (body.get('ok') != true) {
            r.error = 'ההעלאה נכשלה: ' + body.get('error');
            return r;
        }

        update new Case(Id = caseId, HTL_Odata_Sent__c = Datetime.now(), HTL_Odata_Job__c = null);
        r.datasetUrl = (String) body.get('datasetUrl');
        r.created = body.get('created') == true;
        r.isPrivate = body.get('private') == true;
        List<Object> resources = (List<Object>) body.get('resources');
        r.files = resources == null ? 0 : resources.size();
        logUpload(caseId, r, resources);
        return r;
    }

    // חיווי בלוג התיק: פוסט עם הקישור לאתר, כמה קבצים ובאיזו נראות
    static void logUpload(Id caseId, UploadResult r, List<Object> resources) {
        List<String> names = new List<String>();
        if (resources != null) {
            for (Object o : resources) names.add((String) ((Map<String, Object>) o).get('name'));
        }
        String body = 'הועלה למידע לעם' + (r.isPrivate ? ' (פרטי)' : ' (פומבי)') + ': '
            + r.files + (r.files == 1 ? ' קובץ' : ' קבצים')
            + (r.created ? ', בדאטהסט חדש' : ', לדאטהסט הקיים של הבקשה')
            + (names.isEmpty() ? '' : ' · ' + String.join(names, ', '));
        insert new FeedItem(ParentId = caseId, Type = 'LinkPost', LinkUrl = r.datasetUrl,
            Title = 'מידע לעם', Body = body.left(10000));
    }

    // הקבצים שנבחרו, אחרי בדיקה שהם של התיק, ועם ה-PDF של ההודעה שנבחרה (אם נבחרה)
    static List<Id> chosenFiles(Id caseId, List<Id> versionIds, Id messageId) {
        Map<Id, FileRow> allowed = new Map<Id, FileRow>();
        for (FileRow f : files(caseId)) allowed.put(f.versionId, f);
        Long total = 0;
        for (Id v : versionIds) {
            if (!allowed.containsKey(v)) fail('קובץ שלא שייך לתיק הזה.');
            total += allowed.get(v).size;
        }
        // ההודעה כ-PDF: נשמרת בתיק כקובץ ומצורפת כמו כל קובץ
        if (messageId != null) {
            EmailMessage msg;
            for (EmailMessage m : messages(caseId)) if (m.Id == messageId) msg = m;
            if (msg == null) fail('ההודעה שנבחרה לא שייכת לתיק הזה.');
            ContentVersion pdf = messagePdf(caseId, msg);
            versionIds.add(pdf.Id);
            total += pdf.ContentSize == null ? 0 : pdf.ContentSize;
        }
        if (total > MAX_BYTES) fail('הקבצים שנבחרו גדולים מ-25MB. הסירו חלק מהם ושלחו בשני חלקים.');
        return versionIds;
    }

    // קישור שהוזן ידנית לאתר אחר (למשל bit.ly) נשאר; קישור ישן למידע לעם מתעדכן לדאטהסט שהועלה אליו
    @TestVisible
    static Boolean linkChanges(String current, String datasetUrl) {
        if (String.isBlank(datasetUrl) || !datasetUrl.startsWithIgnoreCase('https://') || datasetUrl.length() > 255
            || datasetUrl == current) return false;
        return String.isBlank(current) || current.toLowerCase().contains('odata.org.il/');
    }

    // הבקשה שהדאטהסט שייך לה: בתיק מענה - הבקשה שמעליו
    static Case requestOf(Case c) {
        return c.Parent != null ? c.Parent : c;
    }

    // כמו באתר: "<רשות> - <כותרת הבקשה>". בתיק מענה - של הבקשה שהוא משויך אליה; אחרת - של התיק עצמו
    @TestVisible
    static String subjectOf(Case c) {
        Case req = c.Parent != null && String.isNotBlank(c.Parent.Subject) ? c.Parent : c;
        String s = req.Subject == null ? '' : PREFIX.matcher(req.Subject).replaceFirst('').trim();
        s = FOI_PREFIX.matcher(s).replaceFirst('').trim();
        String authority = req.Account != null ? req.Account.Name : (c.Account != null ? c.Account.Name : null);
        if (String.isBlank(authority) || s.startsWith(authority.trim())) return s;
        return authority.trim() + ' - ' + s;
    }

    static Case getCase(Id caseId) {
        List<Case> cs = [SELECT Id, Subject, Account.Name, HTL_Odata_Dataset__c, odata_link__c, ParentId, Parent.Subject, Parent.Account.Name, Parent.HTL_Odata_Dataset__c, Parent.odata_link__c, HTL_Odata_Sent__c FROM Case WHERE Id = :caseId];
        if (cs.isEmpty()) fail('התיק לא נמצא.');
        return cs[0];
    }

    static User me() {
        return [SELECT HTL_Odata_Inbox__c, HTL_Odata_Org__c FROM User WHERE Id = :UserInfo.getUserId()];
    }

    // ההודעות בתיק עצמו ובתיקי המענה שתחתיו, נכנסות ויוצאות, החדשה קודם
    static List<EmailMessage> messages(Id caseId) {
        Set<Id> cases = new Set<Id>{ caseId };
        for (Case ch : [SELECT Id FROM Case WHERE ParentId = :caseId]) cases.add(ch.Id);
        return [SELECT Id, Subject, MessageDate, Incoming FROM EmailMessage
                WHERE MessageDate != null AND ParentId IN :cases
                ORDER BY MessageDate DESC LIMIT 50];
    }

    static ContentVersion messagePdf(Id caseId, EmailMessage msg) {
        PageReference p = Page.HtlOdataMessagePdf;
        p.getParameters().put('id', msg.Id);
        Blob b;
        try {
            b = Test.isRunningTest() ? Blob.valueOf('pdf') : p.getContentAsPDF();
        } catch (Exception e) {
            fail('יצירת ה-PDF נכשלה: ' + e.getMessage());
        }
        String title = (msg.Incoming ? 'מענה בגוף המייל - ' : 'גוף המייל היוצא - ') + msg.MessageDate.format('dd.MM.yyyy', 'Asia/Jerusalem');
        ContentVersion v = new ContentVersion(Title = title, PathOnClient = title + '.pdf', VersionData = b,
            FirstPublishLocationId = caseId);
        insert v;
        return [SELECT Id, ContentSize FROM ContentVersion WHERE Id = :v.Id];
    }

    // קבצים מהתיק, מהמיילים שלו, ומתיקי המענה שתחתיו (ומהמיילים שלהם), בלי כפילויות
    @TestVisible
    static List<FileRow> files(Id caseId) {
        Map<Id, String> sourceOf = new Map<Id, String>{ caseId => 'התיק' };
        Set<Id> outgoing = new Set<Id>();
        Set<Id> cases = new Set<Id>{ caseId };
        for (Case ch : [SELECT Id, CaseNumber FROM Case WHERE ParentId = :caseId]) {
            cases.add(ch.Id);
            sourceOf.put(ch.Id, 'מענה ' + ch.CaseNumber);
        }
        for (EmailMessage e : [SELECT Id, ParentId, Incoming FROM EmailMessage WHERE ParentId IN :cases]) {
            String place = e.ParentId == caseId ? 'מייל' : sourceOf.get(e.ParentId);
            sourceOf.put(e.Id, e.Incoming ? place + ' נכנס' : place + ' יוצא');
            if (!e.Incoming) outgoing.add(e.Id);
        }
        Map<Id, FileRow> byDoc = new Map<Id, FileRow>();
        for (ContentDocumentLink l : [SELECT LinkedEntityId, ContentDocumentId, ContentDocument.Title, ContentDocument.FileExtension,
                                             ContentDocument.ContentSize, ContentDocument.LatestPublishedVersionId,
                                             ContentDocument.CreatedDate
                                      FROM ContentDocumentLink WHERE LinkedEntityId IN :sourceOf.keySet()]) {
            FileRow seen = byDoc.get(l.ContentDocumentId);
            // קובץ שהגיע גם במייל נכנס נחשב לחלק מהמענה
            if (seen != null) {
                if (!outgoing.contains(l.LinkedEntityId) && !seen.preselected && !isInline(seen)) {
                    seen.preselected = true;
                    seen.source = sourceOf.get(l.LinkedEntityId);
                }
                continue;
            }
            FileRow f = new FileRow();
            f.versionId = l.ContentDocument.LatestPublishedVersionId;
            f.title = l.ContentDocument.Title;
            f.extension = l.ContentDocument.FileExtension == null ? '' : l.ContentDocument.FileExtension.toLowerCase();
            f.size = l.ContentDocument.ContentSize;
            f.sizeLabel = sizeLabel(f.size);
            f.source = sourceOf.get(l.LinkedEntityId);
            f.added = l.ContentDocument.CreatedDate;
            f.preselected = !isInline(f) && !outgoing.contains(l.LinkedEntityId);
            byDoc.put(l.ContentDocumentId, f);
        }
        List<FileRow> out = byDoc.values();
        // החדשים קודם
        List<FileRow> sorted = new List<FileRow>();
        while (!out.isEmpty()) {
            Integer best = 0;
            for (Integer i = 1; i < out.size(); i++) if (out[i].added > out[best].added) best = i;
            sorted.add(out.remove(best));
        }
        return sorted;
    }

    // תמונות חתימה ולוגו שמוטמעות בגוף המייל
    static Boolean isInline(FileRow f) {
        return IMAGE_EXT.contains(f.extension) && f.title != null && INLINE_IMAGE.matcher(f.title.trim()).matches();
    }

    static String sizeLabel(Integer b) {
        if (b == null) return '';
        if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024.0)) + ' KB';
        return (Math.round(b / 104857.6) / 10.0) + ' MB';
    }

    static void fail(String msg) {
        AuraHandledException e = new AuraHandledException(msg);
        e.setMessage(msg);
        throw e;
    }
}
