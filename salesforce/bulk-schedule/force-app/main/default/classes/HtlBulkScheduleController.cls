/**
 * לשונית "תזמון בקשות": יצירה, עריכה, השהיה, מחיקה, הרצת ניסיון, אישור הרצה שנעצרה והיסטוריה.
 * תזמון רץ בשם בעליו, ולכן רק שני השולחים (HtlBulkRequestController.SENDERS) יוצרים ועורכים תזמונים,
 * וכל אחד את שלו. כל משתמש עם גישה יכול להשהות, למחוק ולהפעיל את "השהה הכול".
 */
public with sharing class HtlBulkScheduleController {

    public class Row {
        @AuraEnabled public Id id;
        @AuraEnabled public String name;
        @AuraEnabled public String owner;
        @AuraEnabled public Boolean isMine;
        @AuraEnabled public String status;
        @AuraEnabled public String frequency;
        @AuraEnabled public Datetime nextRun;
        @AuraEnabled public Datetime lastRun;
        @AuraEnabled public String lastResult;
        @AuraEnabled public String lastError;
        @AuraEnabled public String selection;
        @AuraEnabled public String templateName;
        @AuraEnabled public String subject;
        @AuraEnabled public Integer pendingCount;
        @AuraEnabled public Integer maxRecipients;
    }

    public class State {
        @AuraEnabled public List<Row> schedules = new List<Row>();
        @AuraEnabled public Boolean pausedAll;
        @AuraEnabled public Boolean canSchedule;
        @AuraEnabled public String userName;
        @AuraEnabled public String userEmail;
        @AuraEnabled public Integer defaultMax;
    }

    /** טופס התזמון. משמש גם את מסך השליחה הרוחבית כשמתזמנים ממנו (accountIds/types מהבחירה שם). */
    public class Draft {
        @AuraEnabled public Id id { get; set; }
        @AuraEnabled public String name { get; set; }
        @AuraEnabled public String frequency { get; set; }
        @AuraEnabled public Datetime nextRun { get; set; }
        @AuraEnabled public String selectionMode { get; set; }
        @AuraEnabled public List<String> types { get; set; }
        @AuraEnabled public List<Id> accountIds { get; set; }
        @AuraEnabled public String templateId { get; set; }
        @AuraEnabled public String subject { get; set; }
        @AuraEnabled public String body { get; set; }
        @AuraEnabled public String periodMode { get; set; }
        @AuraEnabled public String period { get; set; }
        @AuraEnabled public String periodUnit { get; set; }
        @AuraEnabled public String detail { get; set; }
        @AuraEnabled public Boolean bcc { get; set; }
        @AuraEnabled public Integer maxRecipients { get; set; }
        @AuraEnabled public String notifyEmail { get; set; }
        @AuraEnabled public List<Id> contentDocumentIds { get; set; }
    }

    public class Detail {
        @AuraEnabled public Draft draft;
        @AuraEnabled public Row row;
        @AuraEnabled public List<HtlBulkRequestController.Authority> accounts = new List<HtlBulkRequestController.Authority>();
        @AuraEnabled public List<FileRow> files = new List<FileRow>();
        @AuraEnabled public List<HistoryRow> history = new List<HistoryRow>();
        @AuraEnabled public List<CaseRow> cases = new List<CaseRow>();
    }

    public class CaseRow {
        @AuraEnabled public Id id;
        @AuraEnabled public String caseNumber;
        @AuraEnabled public String authority;
        @AuraEnabled public String subject;
        @AuraEnabled public Datetime sendAt;
        @AuraEnabled public Integer files;
    }

    public class FileRow {
        @AuraEnabled public Id documentId;
        @AuraEnabled public String title;
    }

    public class HistoryRow {
        @AuraEnabled public Id id;
        @AuraEnabled public String name;
        @AuraEnabled public Datetime createdDate;
        @AuraEnabled public String status;
        @AuraEnabled public String period;
        @AuraEnabled public Integer selected;
        @AuraEnabled public Integer sent;
        @AuraEnabled public Integer failed;
        @AuraEnabled public Integer missing;
    }

    public class DryRun {
        @AuraEnabled public Datetime runAt;
        @AuraEnabled public String period;
        @AuraEnabled public Integer count;
        @AuraEnabled public Integer maxRecipients;
        @AuraEnabled public Boolean overMax;
        @AuraEnabled public Boolean pausedAll;
        @AuraEnabled public List<String> noAddress;
        @AuraEnabled public HtlBulkRequestController.Preview preview;
    }

    @AuraEnabled
    public static State getState() {
        State st = new State();
        st.pausedAll = HtlBulkScheduleService.pausedAll();
        st.canSchedule = HtlBulkRequestController.canSend();
        st.userName = UserInfo.getUserName();
        st.userEmail = UserInfo.getUserEmail();
        st.defaultMax = HtlBulkScheduleService.defaultMax();
        for (HTL_Bulk_Schedule__c s : Database.query('SELECT ' + HtlBulkScheduleService.FIELDS
                + ' FROM HTL_Bulk_Schedule__c ORDER BY Status__c, Next_Run__c NULLS LAST, Name LIMIT 500')) {
            st.schedules.add(toRow(s));
        }
        return st;
    }

    @AuraEnabled
    public static Detail getDetail(Id scheduleId) {
        HTL_Bulk_Schedule__c s = find(scheduleId);
        Detail d = new Detail();
        d.row = toRow(s);
        d.draft = toDraft(s);
        if (s.Selection_Mode__c == HtlBulkScheduleService.SEL_FIXED) {
            Map<Id, HtlBulkRecipients.Recipient> rec = HtlBulkRecipients.forAccounts(new Set<Id>(d.draft.accountIds));
            for (Account a : [SELECT Id, Name, Type FROM Account WHERE Id IN :d.draft.accountIds ORDER BY Name]) {
                HtlBulkRecipients.Recipient r = rec.get(a.Id);
                HtlBulkRequestController.Authority row = new HtlBulkRequestController.Authority();
                row.id = a.Id;
                row.name = a.Name;
                row.type = a.Type;
                row.hasEmail = r != null && !r.emails.isEmpty();
                row.emails = row.hasEmail ? String.join(r.emails, ', ') : 'חסרה כתובת';
                d.accounts.add(row);
            }
        }
        for (ContentDocumentLink l : [SELECT ContentDocumentId, ContentDocument.Title FROM ContentDocumentLink WHERE LinkedEntityId = :scheduleId]) {
            FileRow f = new FileRow();
            f.documentId = l.ContentDocumentId;
            f.title = l.ContentDocument.Title;
            d.files.add(f);
        }
        Map<Id, Integer> fileCount = new Map<Id, Integer>();
        List<Case> cases = [SELECT Id, CaseNumber, Account.Name, Subject, HTL_Scheduled_Send__c FROM Case
                            WHERE HTL_Bulk_Schedule__c = :scheduleId AND Status = :HtlBulkScheduleCases.S_SCHEDULED ORDER BY Account.Name];
        if (!cases.isEmpty()) {
            Set<Id> caseIds = new Map<Id, Case>(cases).keySet();
            for (ContentDocumentLink l : [SELECT LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN :caseIds]) {
                fileCount.put(l.LinkedEntityId, (fileCount.containsKey(l.LinkedEntityId) ? fileCount.get(l.LinkedEntityId) : 0) + 1);
            }
        }
        for (Case c : cases) {
            CaseRow cr = new CaseRow();
            cr.id = c.Id;
            cr.caseNumber = c.CaseNumber;
            cr.authority = c.Account.Name;
            cr.subject = c.Subject;
            cr.sendAt = c.HTL_Scheduled_Send__c;
            cr.files = fileCount.containsKey(c.Id) ? fileCount.get(c.Id) : 0;
            d.cases.add(cr);
        }
        for (HTL_Bulk_Request__c br : [SELECT Id, Name, CreatedDate, Status__c, Period__c, Selected_Count__c, Sent_Count__c,
                                              Failed_Count__c, Missing_Email_Count__c
                                       FROM HTL_Bulk_Request__c WHERE Schedule__c = :scheduleId ORDER BY CreatedDate DESC LIMIT 100]) {
            HistoryRow h = new HistoryRow();
            h.id = br.Id;
            h.name = br.Name;
            h.createdDate = br.CreatedDate;
            h.status = br.Status__c;
            h.period = br.Period__c;
            h.selected = num(br.Selected_Count__c);
            h.sent = num(br.Sent_Count__c);
            h.failed = num(br.Failed_Count__c);
            h.missing = num(br.Missing_Email_Count__c);
            d.history.add(h);
        }
        return d;
    }

    /** שמירה. לפני השמירה רצה הרצת ניסיון של ההרצה הבאה, כך שתבנית חסרה או שדה חובה ריק נתפסים עכשיו ולא במועד השליחה. */
    @AuraEnabled
    public static Id save(Draft d) {
        if (!HtlBulkRequestController.canSend()) {
            throw error('תזמון רץ בשם מי שיצר אותו, ולכן רק foi@htl.org.il ו-zomer@octopus.org.il יוצרים ועורכים תזמונים. המשתמש הנוכחי: ' + UserInfo.getUserName());
        }
        if (d == null) throw error('חסרים פרטי התזמון.');
        HTL_Bulk_Schedule__c s;
        HTL_Bulk_Schedule__c before;
        if (d.id == null) {
            s = new HTL_Bulk_Schedule__c(Status__c = HtlBulkScheduleService.S_ACTIVE);
        } else {
            s = find(d.id);
            requireOwner(s, 'לערוך');
            before = s.clone(true, true);
        }
        if (String.isBlank(d.name)) throw error('חסר שם לתזמון.');
        if (String.isBlank(d.frequency)) throw error('חסרה תדירות.');
        if (d.nextRun == null) throw error('חסר מועד ההרצה (הראשונה).');
        Boolean timeChanged = s.Next_Run__c != d.nextRun;
        if (timeChanged && d.nextRun <= Datetime.now()) throw error('מועד ההרצה חייב להיות בעתיד.');
        if (d.maxRecipients != null && d.maxRecipients < 1) throw error('התקרה חייבת להיות לפחות 1.');

        s.Name = d.name.trim().left(80);
        s.Frequency__c = d.frequency;
        s.Next_Run__c = d.nextRun;
        s.Day_Of_Month__c = d.nextRun.day();
        s.Selection_Mode__c = d.selectionMode == HtlBulkScheduleService.SEL_FIXED ? HtlBulkScheduleService.SEL_FIXED : HtlBulkScheduleService.SEL_TYPES;
        s.Account_Types__c = d.types == null ? null : String.join(d.types, ';');
        s.Account_Ids__c = d.accountIds == null ? null : String.join(d.accountIds, ';');
        if (s.Selection_Mode__c == HtlBulkScheduleService.SEL_FIXED) s.Account_Types__c = null;
        else s.Account_Ids__c = null;
        s.Template_Id__c = String.isBlank(d.templateId) ? null : d.templateId;
        if (s.Template_Id__c != null && !allowedTemplate(s.Template_Id__c)) {
            throw error('התבנית שנבחרה אינה בתיקיית התבניות של השולח (' + UserInfo.getUserName() + '). בחר/י תבנית מהרשימה.');
        }
        s.Template_Name__c = null;
        if (s.Template_Id__c != null) {
            for (EmailTemplate t : [SELECT Name FROM EmailTemplate WHERE Id = :s.Template_Id__c]) s.Template_Name__c = t.Name;
        }
        s.Subject__c = d.subject == null ? null : d.subject.trim().left(255);
        s.Body__c = d.body;
        s.Period_Mode__c = String.isBlank(d.periodMode) ? HtlBulkScheduleService.P_NONE : d.periodMode;
        s.Period__c = String.isBlank(d.period) ? null : d.period.trim().left(255);
        s.Period_Unit__c = String.isBlank(d.periodUnit) ? defaultUnit(d.frequency) : d.periodUnit;
        s.Detail__c = String.isBlank(d.detail) ? null : d.detail.trim();
        s.Bcc_Self__c = d.bcc == true;
        s.Max_Recipients__c = d.maxRecipients;
        s.Notify_Email__c = String.isBlank(d.notifyEmail) ? null : d.notifyEmail.trim();
        if (s.Notify_Email__c != null && !Pattern.matches('[^@\\s]+@[^@\\s]+\\.[^@\\s]+', s.Notify_Email__c)) throw error('כתובת ההודעה אינה תקינה.');
        if (s.Status__c == HtlBulkScheduleService.S_DONE) s.Status__c = HtlBulkScheduleService.S_ACTIVE;

        try {
            // לפי הבחירה בטופס (עותק בלי Id), לא לפי הבקשות המתוזמנות שעוד לא עודכנו
            HtlBulkRequestController.previewOf(HtlBulkScheduleService.buildRequest(s.clone(false, true), d.nextRun.date()));
        } catch (Exception e) {
            throw error('התזמון לא נשמר, כי הרצת הניסיון של ההרצה הבאה נכשלה: ' + e.getMessage());
        }

        upsert s;
        if (d.contentDocumentIds != null && !d.contentDocumentIds.isEmpty()) {
            Set<Id> have = new Set<Id>(HtlBulkScheduleService.documentIds(s.Id));
            List<ContentDocumentLink> links = new List<ContentDocumentLink>();
            for (Id docId : d.contentDocumentIds) {
                if (have.add(docId)) links.add(new ContentDocumentLink(ContentDocumentId = docId, LinkedEntityId = s.Id, ShareType = 'V'));
            }
            insert links;
        }
        s = HtlBulkScheduleService.load(new Set<Id>{ s.Id })[0];
        HtlBulkScheduleCases.sync(s, before);
        HtlBulkScheduleService.scheduleNext(s);
        update new HTL_Bulk_Schedule__c(Id = s.Id, Job_Id__c = s.Job_Id__c);
        HtlBulkScheduleService.ensureDaily();
        return s.Id;
    }

    /** השהיה או חידוש. בחידוש תזמון מחזורי שמועדו עבר מתקדם למועד הבא, וחד פעמי צריך מועד חדש. */
    @AuraEnabled
    public static void setPaused(Id scheduleId, Boolean paused) {
        HTL_Bulk_Schedule__c s = find(scheduleId);
        if (paused == true) {
            HtlBulkScheduleService.abort(s.Job_Id__c);
            s.Job_Id__c = null;
            s.Status__c = HtlBulkScheduleService.S_PAUSED;
        } else {
            if (s.Next_Run__c == null || s.Next_Run__c <= Datetime.now()) {
                if (HtlBulkScheduleService.months(s.Frequency__c) == 0) throw error('מועד התזמון החד פעמי עבר. ערוך/י אותו וקבע/י מועד חדש.');
                HtlBulkScheduleService.advance(s);
            }
            s.Status__c = HtlBulkScheduleService.S_ACTIVE;
            HtlBulkScheduleService.scheduleNext(s);
        }
        update s;
        // מועד ההרצה אולי התקדם: הבקשות המתוזמנות מקבלות את המועד החדש
        if (paused != true) HtlBulkScheduleCases.sync(s, null);
    }

    @AuraEnabled
    public static void remove(Id scheduleId) {
        HTL_Bulk_Schedule__c s = find(scheduleId);
        HtlBulkScheduleService.abort(s.Job_Id__c);
        HtlBulkScheduleCases.cancelFor(new Set<Id>{ s.Id });
        delete s;
    }

    @AuraEnabled
    public static void removeFile(Id scheduleId, Id documentId) {
        HTL_Bulk_Schedule__c s = find(scheduleId);
        requireOwner(s, 'לערוך');
        delete [SELECT Id FROM ContentDocumentLink WHERE LinkedEntityId = :scheduleId AND ContentDocumentId = :documentId];
    }

    /** הרצת ניסיון של ההרצה הבאה: הנמענים כפי שהם עכשיו, התקופה המחושבת ומייל לדוגמה. לא נשמר ולא נשלח דבר. */
    @AuraEnabled
    public static DryRun dryRun(Id scheduleId) {
        HTL_Bulk_Schedule__c s = find(scheduleId);
        DryRun r = new DryRun();
        r.runAt = s.Next_Run__c;
        Date runDate = s.Next_Run__c == null ? Date.today() : s.Next_Run__c.date();
        HtlBulkRequestController.Request req = HtlBulkScheduleService.buildRequest(s, runDate);
        r.period = req.period;
        r.count = req.caseIds.size();
        Set<Id> withCase = new Set<Id>(req.accountIds);
        List<Id> selected = HtlBulkScheduleService.accountIds(s);
        r.noAddress = new List<String>();
        for (Account a : [SELECT Name FROM Account WHERE Id IN :selected AND Id NOT IN :withCase ORDER BY Name]) {
            r.noAddress.add(a.Name);
        }
        r.maxRecipients = HtlBulkScheduleService.maxFor(s);
        r.overMax = r.count > r.maxRecipients;
        r.pausedAll = HtlBulkScheduleService.pausedAll();
        try {
            r.preview = HtlBulkRequestController.previewOf(req);
        } catch (Exception e) {
            throw error('הרצת הניסיון נכשלה: ' + e.getMessage());
        }
        return r;
    }

    /** אישור הרצה שנעצרה מעל התקרה, או "הרץ עכשיו". רק בעל התזמון, כי השליחה יוצאת בשמו. */
    @AuraEnabled
    public static HtlBulkScheduleService.Outcome runNow(Id scheduleId) {
        if (HtlBulkScheduleService.pausedAll()) throw error('כל התזמונים מושהים ("השהה הכול"). בטל/י את ההשהיה קודם.');
        List<HTL_Bulk_Schedule__c> locked = Database.query('SELECT ' + HtlBulkScheduleService.FIELDS + ' FROM HTL_Bulk_Schedule__c WHERE Id = :scheduleId FOR UPDATE');
        if (locked.isEmpty()) throw error('התזמון לא נמצא.');
        HTL_Bulk_Schedule__c s = locked[0];
        requireOwner(s, 'להריץ');
        if (s.Status__c == HtlBulkScheduleService.S_DONE) throw error('התזמון הסתיים.');
        if (s.Next_Run__c == null) s.Next_Run__c = Datetime.now();
        // כשל לא נזרק: התוצאה, השגיאה והמייל לשולח נשמרים, והמסך מציג את ההודעה
        return HtlBulkScheduleService.run(s, true);
    }

    @AuraEnabled
    public static void setPausedAll(Boolean paused) {
        HtlBulkScheduleService.setPausedAll(paused);
    }

    // ---------- עזר ----------

    static HTL_Bulk_Schedule__c find(Id scheduleId) {
        List<HTL_Bulk_Schedule__c> rows = Database.query('SELECT ' + HtlBulkScheduleService.FIELDS + ' FROM HTL_Bulk_Schedule__c WHERE Id = :scheduleId');
        if (rows.isEmpty()) throw error('התזמון לא נמצא.');
        return rows[0];
    }

    static void requireOwner(HTL_Bulk_Schedule__c s, String verb) {
        if (s.OwnerId != UserInfo.getUserId()) {
            throw error('התזמון רץ בשם ' + s.Owner.Username + ', ורק הוא יכול ' + verb + ' אותו. אפשר להשהות או למחוק.');
        }
    }

    /** התבניות לפי השולח (הצלחה / התמנון) נקבעות במקום אחד: HtlBulkRequestController.getContext. */
    static Boolean allowedTemplate(String templateId) {
        for (HtlBulkRequestController.Option o : HtlBulkRequestController.getContext().templates) {
            if (o.value == templateId || (o.value != null && o.value.left(15) == templateId.left(15))) return true;
        }
        return false;
    }

    static String defaultUnit(String frequency) {
        switch on frequency {
            when 'חודשי' { return 'חודש'; }
            when 'חצי שנתי' { return 'חצי שנה'; }
            when 'שנתי' { return 'שנה'; }
            when else { return 'רבעון'; }
        }
    }

    static Row toRow(HTL_Bulk_Schedule__c s) {
        Row r = new Row();
        r.id = s.Id;
        r.name = s.Name;
        r.owner = s.Owner.Username;
        r.isMine = s.OwnerId == UserInfo.getUserId();
        r.status = s.Status__c;
        r.frequency = s.Frequency__c;
        r.nextRun = s.Next_Run__c;
        r.lastRun = s.Last_Run__c;
        r.lastResult = s.Last_Result__c;
        r.lastError = s.Last_Error__c;
        r.selection = s.Selection_Mode__c == HtlBulkScheduleService.SEL_FIXED
            ? 'רשימה קבועה: ' + HtlBulkScheduleService.splitList(s.Account_Ids__c).size() + ' רשויות'
            : 'סוג: ' + String.join(HtlBulkScheduleService.splitList(s.Account_Types__c), ', ');
        r.templateName = s.Template_Name__c;
        r.subject = s.Subject__c;
        r.pendingCount = num(s.Pending_Count__c);
        r.maxRecipients = HtlBulkScheduleService.maxFor(s);
        return r;
    }

    static Draft toDraft(HTL_Bulk_Schedule__c s) {
        Draft d = new Draft();
        d.id = s.Id;
        d.name = s.Name;
        d.frequency = s.Frequency__c;
        d.nextRun = s.Next_Run__c;
        d.selectionMode = s.Selection_Mode__c;
        d.types = HtlBulkScheduleService.splitList(s.Account_Types__c);
        d.accountIds = new List<Id>();
        for (String x : HtlBulkScheduleService.splitList(s.Account_Ids__c)) d.accountIds.add(Id.valueOf(x));
        d.templateId = s.Template_Id__c;
        d.subject = s.Subject__c;
        d.body = s.Body__c;
        d.periodMode = s.Period_Mode__c;
        d.period = s.Period__c;
        d.periodUnit = s.Period_Unit__c;
        d.detail = s.Detail__c;
        d.bcc = s.Bcc_Self__c;
        d.maxRecipients = s.Max_Recipients__c == null ? null : s.Max_Recipients__c.intValue();
        d.notifyEmail = s.Notify_Email__c;
        return d;
    }

    static Integer num(Decimal d) {
        return d == null ? null : d.intValue();
    }

    static AuraHandledException error(String msg) {
        AuraHandledException e = new AuraHandledException(msg);
        e.setMessage(msg);
        return e;
    }
}
