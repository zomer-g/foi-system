/**
 * REST API for the HTL workspace app (htl-workspace on xhostd). The app calls it with each user's own OAuth token,
 * so everything runs as that user with sharing. It only wraps logic that already exists in the org:
 * template panel and rendering (HtlRequestTemplatesController), manual linking (HtlManualLink), and sending the way
 * HtlFoiClaudeAction sends follow-ups (setWhatId, BCC, org-wide address, the Pending status flip undone).
 *
 * POST /services/apexrest/htl/workspace  body {"action": "...", ...}  →  200 JSON, or 400 {"error": "..."}
 *   panel        {caseId}                         templates offered on the request + who can send
 *   render       {caseId, templateId}             subject, html, recipients, template files, missing fields
 *   send         {caseId, to[], cc[], subject, html, contentVersionIds[], bcc}
 *   linkContext  {caseId, term}                   HtlManualLink.load
 *   linkFind     {caseId, term}                   {requests: HtlManualLink.find}
 *   link         {caseId, requestId, docType, docDate}
 *   emailTypes   {caseId}                         HtlEmailType.load: each mail from the authority in the request family,
 *                                                 with what the router classifies it as and what the user set
 *   emailType    {caseId, emailId, type}          HtlEmailType.setType: set one mail's type; the request follows it
 *   export       {caseId}                         the request family's correspondence (HtlCaseExportService): header,
 *                                                 messages, Markdown; the app prints it (browser "Save as PDF")
 *   odataLoad    {caseId}                         HtlOdataSend.load: files, messages, the user's odata inbox / org
 *   odataSend    {caseId, versionIds[], subject, messageId}            "מידע לעם" by email
 *   odataPrepare {caseId, versionIds[], subject, messageId, isPublic, notes}  "מידע לעם API" step 1 → {nonce}
 *   odataUpload  {caseId, nonce}                  step 2: foi-commissioners-sync uploads the files
 *
 * New requests (no caseId): the bulk request engine (HtlBulkRequestController) also makes a single request, one
 * authority being a bulk of one, and a scheduled request is a bulk schedule (HtlBulkScheduleController).
 *   newContext      {}                             authority types, templates (with the fields each needs), sender
 *   authorities     {types[], term, withEmail}     authorities with their recipients
 *   authority       {accountId}                    one authority
 *   bulkPreview     {req}                          recipients and a sample mail, nothing saved
 *   bulkSend        {req}                          submit (req.testAddress: one mail to that address only)
 *   schedules       {}                             HtlBulkScheduleController.getState
 *   schedule        {scheduleId}                   getDetail
 *   scheduleSave    {draft}                        save (runs a dry run of the next run first)
 *   schedulePause   {scheduleId, paused}
 *   scheduleDryRun  {scheduleId}
 *   scheduleRunNow  {scheduleId}                   approve a held run, or run now (owner only)
 *
 * A general outreach (not an FOI request: a meeting request, a note to public inquiries) goes through HtlOutreach:
 * one "פנייה כללית" Case per authority, sent to the contacts of a role (HTL_Contact_Role__c).
 *   contactRoles    {}                             the roles, for recipientRole
 *   outreachPreview {req}                          recipients and a sample mail, nothing saved
 *   outreachSend    {req}                          submit (req.testAddress: one mail to that address only) → {bulkId}
 */
@RestResource(urlMapping='/htl/workspace/*')
global with sharing class HtlWorkspaceApi {

    static final Integer MAX_RECIPIENTS = 20;
    static final Integer MAX_FILES = 10;
    // rolled back as a whole on an error; odataUpload is not here: it makes a callout, which a savepoint would block
    static final Set<String> WRITES = new Set<String>{ 'send', 'link', 'emailType', 'bulkSend', 'scheduleSave', 'schedulePause', 'scheduleRunNow',
        'odataSend', 'odataPrepare', 'outreachSend' };

    public class ApiException extends Exception {}

    public class Sender {
        public Boolean canSend;
        public String fromAddress;
        public Boolean orgWide;
    }

    public class FileRef {
        public Id contentVersionId;
        public String title;
        public String extension;
        public Integer size;
    }

    public class Rendered {
        public Id rootId;
        public String subject;
        public String html;
        public List<String> to = new List<String>();
        public List<String> missing = new List<String>();
        public List<FileRef> files = new List<FileRef>();
        public Sender sender;
    }

    public class Sent {
        public Id caseId;
        public Id emailMessageId;
        public List<String> to;
        public String fromAddress;
    }

    @HttpPost
    global static void doPost() {
        RestResponse res = RestContext.response;
        res.addHeader('Content-Type', 'application/json; charset=utf-8');
        Savepoint sp = null;
        try {
            Map<String, Object> body = (Map<String, Object>) JSON.deserializeUntyped(RestContext.request.requestBody.toString());
            String action = str(body, 'action');
            if (WRITES.contains(action)) sp = Database.setSavepoint();
            res.responseBody = Blob.valueOf(JSON.serialize(handle(action, body), true));
            res.statusCode = 200;
        } catch (Exception e) {
            if (sp != null) Database.rollback(sp);
            res.statusCode = 400;
            res.responseBody = Blob.valueOf(JSON.serialize(new Map<String, String>{ 'error' => message(e) }));
        }
    }

    @TestVisible
    static Object handle(String action, Map<String, Object> body) {
        Object out = handleNew(action, body);
        if (out != null) return out;
        Id caseId = (Id) str(body, 'caseId');
        if (caseId == null) throw new ApiException('חסר caseId.');
        switch on action {
            when 'panel' {
                return new Map<String, Object>{ 'panel' => HtlRequestTemplatesController.panel(caseId), 'sender' => sender() };
            }
            when 'render' {
                return render(caseId, (Id) str(body, 'templateId'));
            }
            when 'send' {
                return send(caseId, strings(body, 'to'), strings(body, 'cc'), str(body, 'subject'), str(body, 'html'),
                            strings(body, 'contentVersionIds'), body.get('bcc') != false, false);
            }
            when 'linkContext' {
                return HtlManualLink.load(caseId, str(body, 'term'));
            }
            when 'linkFind' {
                return new Map<String, Object>{ 'requests' => HtlManualLink.find(caseId, str(body, 'term')) };
            }
            when 'link' {
                // HtlManualLink throws AuraHandledException, whose message Apex hides; check the common cases first
                Id requestId = (Id) str(body, 'requestId');
                if (requestId == null) throw new ApiException('לא נבחרה בקשה.');
                if (requestId == caseId) throw new ApiException('אי אפשר לשייך תיק לעצמו.');
                if ([SELECT ParentId FROM Case WHERE Id = :requestId].ParentId != null) {
                    throw new ApiException('התיק שנבחר הוא מענה בעצמו. בחרו את הבקשה המקורית.');
                }
                String d = str(body, 'docDate');
                return new Map<String, Object>{ 'requestId' => HtlManualLink.link(caseId, (Id) str(body, 'requestId'),
                    str(body, 'docType'), String.isBlank(d) ? null : Date.valueOf(d)) };
            }
            when 'emailTypes' {
                return HtlEmailType.load(caseId);
            }
            when 'emailType' {
                return HtlEmailType.setType(caseId, (Id) str(body, 'emailId'), str(body, 'type'));
            }
            when 'export' {
                // the correspondence of the whole request family (HtlCaseExportService): header + messages, and Markdown
                HtlCaseExportService.Bundle ex = HtlCaseExportService.build(caseId);
                return new Map<String, Object>{ 'header' => ex.header, 'messages' => ex.messages,
                    'fileName' => HtlCaseExportService.fileName(ex.header, 'md'), 'markdown' => HtlCaseExportService.toMarkdown(ex) };
            }
            when 'odataLoad' {
                return HtlOdataSend.load(caseId);
            }
            when 'odataSend' {
                return new Map<String, Object>{ 'sentAt' => HtlOdataSend.send(caseId, ids(body, 'versionIds'), str(body, 'subject'),
                    (Id) str(body, 'messageId')) };
            }
            when 'odataPrepare' {
                // step 1 of the upload API: a one-time job on the case; step 2 (odataUpload) is a separate call, because a
                // callout can't follow a write in the same transaction
                return new Map<String, Object>{ 'nonce' => HtlOdataSend.prepareUpload(caseId, ids(body, 'versionIds'),
                    str(body, 'subject'), (Id) str(body, 'messageId'), body.get('isPublic') == true, str(body, 'notes')) };
            }
            when 'odataUpload' {
                return HtlOdataSend.upload(caseId, str(body, 'nonce'));
            }
            when else {
                throw new ApiException('פעולה לא מוכרת: ' + action);
            }
        }
    }

    static List<Id> ids(Map<String, Object> body, String key) {
        List<Id> out = new List<Id>();
        for (String s : strings(body, key)) out.add((Id) s);
        return out;
    }

    /** Actions that start new requests, or null when the action is not one of them. */
    @TestVisible
    static Object handleNew(String action, Map<String, Object> body) {
        switch on action {
            when 'newContext' {
                return new Map<String, Object>{ 'context' => HtlBulkRequestController.getContext(), 'sender' => sender(),
                    'sendersText' => HtlBulkRequestController.sendersText() };
            }
            when 'authorities' {
                return new Map<String, Object>{ 'authorities' => HtlBulkRequestController.searchAuthorities(strings(body, 'types'),
                    str(body, 'term'), body.get('withEmail') == true) };
            }
            when 'authority' {
                return new Map<String, Object>{ 'authority' => HtlBulkRequestController.getAuthority((Id) str(body, 'accountId')) };
            }
            when 'bulkPreview' {
                return HtlBulkRequestController.previewOf(request(body));
            }
            when 'bulkSend' {
                return new Map<String, Object>{ 'bulkId' => HtlBulkRequestController.submit(request(body)) };
            }
            when 'contactRoles' {
                List<String> roles = new List<String>(HtlContactRoles.roles());
                roles.add(HtlContactRoles.ALL);
                return new Map<String, Object>{ 'roles' => roles, 'commissioner' => HtlContactRoles.COMMISSIONER };
            }
            when 'outreachPreview' {
                return HtlOutreach.preview(outreach(body));
            }
            when 'outreachSend' {
                return new Map<String, Object>{ 'bulkId' => HtlOutreach.submit(outreach(body)) };
            }
            when 'schedules' {
                return HtlBulkScheduleController.getState();
            }
            when 'schedule' {
                return HtlBulkScheduleController.getDetail(scheduleId(body));
            }
            when 'scheduleSave' {
                Object d = body.get('draft');
                if (d == null) throw new ApiException('חסרים פרטי התזמון.');
                HtlBulkScheduleController.Draft draft = (HtlBulkScheduleController.Draft) JSON.deserialize(JSON.serialize(d),
                    HtlBulkScheduleController.Draft.class);
                return new Map<String, Object>{ 'scheduleId' => HtlBulkScheduleController.save(draft) };
            }
            when 'schedulePause' {
                HtlBulkScheduleController.setPaused(scheduleId(body), body.get('paused') == true);
                return new Map<String, Object>{ 'ok' => true };
            }
            when 'scheduleDryRun' {
                return HtlBulkScheduleController.dryRun(scheduleId(body));
            }
            when 'scheduleRunNow' {
                return HtlBulkScheduleController.runNow(scheduleId(body));
            }
        }
        return null;
    }

    static HtlBulkRequestController.Request request(Map<String, Object> body) {
        Object r = body.get('req');
        if (r == null) throw new ApiException('חסרים פרטי הבקשה.');
        return (HtlBulkRequestController.Request) JSON.deserialize(JSON.serialize(r), HtlBulkRequestController.Request.class);
    }

    static HtlOutreach.Request outreach(Map<String, Object> body) {
        Object r = body.get('req');
        if (r == null) throw new ApiException('חסרים פרטי הפנייה.');
        return (HtlOutreach.Request) JSON.deserialize(JSON.serialize(r), HtlOutreach.Request.class);
    }

    static Id scheduleId(Map<String, Object> body) {
        Id sid = (Id) str(body, 'scheduleId');
        if (sid == null) throw new ApiException('חסר scheduleId.');
        return sid;
    }

    public static Sender sender() {
        Sender s = new Sender();
        s.canSend = HtlBulkRequestController.canSend();
        Boolean htl = HtlBulkRequestController.isHtlSender();
        s.orgWide = htl && HtlBulkRequestController.orgWideId() != null;
        s.fromAddress = s.orgWide ? HtlBulkRequestController.HTL_FROM : UserInfo.getUserEmail();
        return s;
    }

    /** The template rendered against the request, as the composer starts it. Nothing is sent. */
    public static Rendered render(Id caseId, Id templateId) {
        if (templateId == null) throw new ApiException('חסר templateId.');
        HtlRequestTemplatesController.Draft d = HtlRequestTemplatesController.render(caseId, templateId);
        Rendered r = new Rendered();
        r.rootId = root(caseId);
        r.subject = d.subject;
        r.html = d.htmlBody;
        r.missing = d.missing;
        r.sender = sender();
        Case c = [SELECT AccountId, ContactEmail FROM Case WHERE Id = :r.rootId];
        if (String.isNotBlank(c.ContactEmail)) r.to.add(c.ContactEmail.trim().toLowerCase());
        else if (c.AccountId != null) {
            HtlBulkRecipients.Recipient rec = HtlBulkRecipients.forAccounts(new Set<Id>{ c.AccountId }).get(c.AccountId);
            if (rec != null) r.to.addAll(rec.emails);
        }
        Set<Id> docs = new Set<Id>();
        for (ContentDocumentLink l : [SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = :templateId]) {
            docs.add(l.ContentDocumentId);
        }
        for (ContentVersion v : [SELECT Id, Title, FileExtension, ContentSize FROM ContentVersion
                                 WHERE ContentDocumentId IN :docs AND IsLatest = true ORDER BY Title]) {
            FileRef f = new FileRef();
            f.contentVersionId = v.Id;
            f.title = v.Title;
            f.extension = v.FileExtension;
            f.size = v.ContentSize;
            r.files.add(f);
        }
        return r;
    }

    /**
     * Sends from the request (the root Case), so it is logged as an EmailMessage there and the router sees it.
     * skipSenderCheck is for tests only: the test user is not one of the senders.
     */
    @TestVisible
    static Sent send(Id caseId, List<String> to, List<String> cc, String subject, String html, List<String> versionIds,
                     Boolean bcc, Boolean skipSenderCheck) {
        if (!skipSenderCheck && !HtlBulkRequestController.canSend()) {
            throw new ApiException('השליחה מותרת רק למשתמשים ' + HtlBulkRequestController.sendersText() + '. המשתמש הנוכחי: ' + UserInfo.getUserName());
        }
        to = clean(to);
        cc = clean(cc);
        if (to.isEmpty()) throw new ApiException('אין נמענים.');
        if (to.size() + cc.size() > MAX_RECIPIENTS) throw new ApiException('יותר מ-' + MAX_RECIPIENTS + ' נמענים.');
        if (String.isBlank(subject)) throw new ApiException('חסר נושא.');
        if (String.isBlank(html)) throw new ApiException('חסר תוכן.');
        if (html.contains('{{{')) throw new ApiException('התבנית לא מוזגה במלואה. אין לשלוח.');
        if (versionIds.size() > MAX_FILES) throw new ApiException('יותר מ-' + MAX_FILES + ' קבצים.');

        Id rootId = root(caseId);
        Case c = [SELECT Id, Status FROM Case WHERE Id = :rootId];
        // only files this user can read
        List<Id> files = new List<Id>();
        for (ContentVersion v : [SELECT Id FROM ContentVersion WHERE Id IN :versionIds]) files.add(v.Id);
        if (files.size() != versionIds.size()) throw new ApiException('אחד הקבצים לא נמצא או שאין הרשאה אליו.');

        Messaging.reserveSingleEmailCapacity(1);
        Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
        m.setSubject(subject.trim());
        m.setHtmlBody(html);
        m.setPlainTextBody(plain(html));
        m.setToAddresses(to);
        if (!cc.isEmpty()) m.setCcAddresses(cc);
        // HTL: a copy to foi@ (back through Email-to-Case). Another sender: a copy to their own mailbox, like the bulk send
        if (bcc) m.setBccAddresses(new List<String>{ HtlBulkRequestController.isHtlSender() ? HtlBulkRequestBatch.HTL_BCC : UserInfo.getUserEmail() });
        if (!files.isEmpty()) m.setEntityAttachments(files);
        m.setWhatId(c.Id);
        m.setSaveAsActivity(true);
        m.setUseSignature(false);
        m.setCharset('UTF-8');
        Sender s = sender();
        if (s.orgWide) m.setOrgWideEmailAddressId(HtlBulkRequestController.orgWideId());

        String before = c.Status;
        Messaging.SendEmailResult r = Messaging.sendEmail(new List<Messaging.SingleEmailMessage>{ m }, false)[0];
        if (!r.isSuccess()) throw new ApiException('השליחה נכשלה: ' + r.getErrors()[0].getMessage());
        // an outgoing email from a Case moves it to Pending; undo only that platform move
        Case after = [SELECT Status FROM Case WHERE Id = :c.Id];
        if (after.Status == 'Pending' && before != 'Pending') update new Case(Id = c.Id, Status = before);

        Sent out = new Sent();
        out.caseId = c.Id;
        out.to = to;
        out.fromAddress = s.fromAddress;
        for (EmailMessage e : [SELECT Id FROM EmailMessage WHERE ParentId = :c.Id AND Incoming = false
                               ORDER BY CreatedDate DESC LIMIT 1]) out.emailMessageId = e.Id;
        return out;
    }

    static Id root(Id caseId) {
        Id cur = caseId;
        for (Integer i = 0; i < 5; i++) {
            Case c = [SELECT ParentId FROM Case WHERE Id = :cur];
            if (c.ParentId == null) return cur;
            cur = c.ParentId;
        }
        return cur;
    }

    @TestVisible
    static List<String> clean(List<String> raw) {
        List<String> out = new List<String>();
        Pattern p = Pattern.compile('^[^@\\s<>,;]+@[^@\\s<>,;]+\\.[^@\\s<>,;]+$');
        for (String a : raw) {
            if (String.isBlank(a)) continue;
            String x = a.trim().toLowerCase();
            if (!p.matcher(x).matches()) throw new ApiException('כתובת לא תקינה: ' + a);
            if (!out.contains(x)) out.add(x);
        }
        return out;
    }

    static String plain(String html) {
        return html.replaceAll('(?i)<br\\s*/?>', '\n').replaceAll('(?i)</p>', '\n\n').stripHtmlTags();
    }

    static String str(Map<String, Object> body, String key) {
        Object v = body.get(key);
        return v == null ? null : String.valueOf(v);
    }

    static List<String> strings(Map<String, Object> body, String key) {
        List<String> out = new List<String>();
        Object v = body.get(key);
        if (v instanceof List<Object>) {
            for (Object o : (List<Object>) v) if (o != null) out.add(String.valueOf(o));
        }
        return out;
    }

    static String message(Exception e) {
        if (e instanceof ApiException) return e.getMessage();
        if (e instanceof DmlException) return ((DmlException) e).getDmlMessage(0);
        if (e instanceof HtlBulkRequestController.BulkException) return e.getMessage();
        if (e instanceof HtlEmailType.TypeException) return e.getMessage();
        // AuraHandledException.getMessage() returns only 'Script-thrown exception', unless the thrower called setMessage
        if (e instanceof AuraHandledException) {
            String m = e.getMessage();
            return String.isBlank(m) || m == 'Script-thrown exception' ? 'הפעולה נכשלה ב-Salesforce.' : m;
        }
        return e.getTypeName() + ': ' + e.getMessage();
    }
}
