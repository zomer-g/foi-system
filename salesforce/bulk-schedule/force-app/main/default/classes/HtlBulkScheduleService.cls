/**
 * תזמון בקשות: מריץ תזמון שהגיע מועדו דרך אותה שליחה של הלשונית (HtlBulkRequestController.send),
 * כך שכל הרצה יוצרת HTL_Bulk_Request__c ו-Case לכל רשות בדיוק כמו שליחה ידנית.
 * השליחה רצה בשם המשתמש שמריץ אותה, ולכן כל תזמון רץ בעבודה מתוזמנת של בעל הרשומה (השולח):
 * עבודה חד פעמית במועד ההרצה הבאה, ובדיקה יומית ב-08:00 שתופסת הרצות שהוחמצו.
 */
public without sharing class HtlBulkScheduleService {

    public static final String S_ACTIVE = 'פעיל';
    public static final String S_PAUSED = 'מושהה';
    public static final String S_HELD = 'ממתין לאישור';
    public static final String S_DONE = 'הסתיים';
    public static final String F_ONCE = 'חד פעמי';
    public static final String SEL_TYPES = 'לפי סוג רשות';
    public static final String SEL_FIXED = 'רשימה קבועה';
    public static final String P_NONE = 'ללא';
    public static final String P_FIXED = 'קבועה';
    public static final String P_PREV = 'התקופה הקודמת';
    public static final String PH_PERIOD = '{תקופה}';
    public static final Integer DEFAULT_MAX = 300;
    public static final String JOB_PREFIX = 'HTL bulk schedule';
    public static final String DAILY_CRON = '0 0 8 * * ?';
    // הסטטוס שהבקשה הרוחבית נמצאת בו עד שהשליחה מסתיימת (HtlBulkRequestBatch.finish)
    public static final String BR_SENDING = 'בשליחה';

    static final List<String> MONTHS = new List<String>{
        'ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'
    };
    static final List<String> QUARTERS = new List<String>{ 'ראשון', 'שני', 'שלישי', 'רביעי' };

    public static final String FIELDS = 'Id, Name, OwnerId, Owner.Name, Owner.Username, Owner.Email, Status__c, Frequency__c, Next_Run__c, Last_Run__c, '
        + 'Day_Of_Month__c, Max_Recipients__c, Pending_Count__c, Selection_Mode__c, Account_Types__c, Account_Ids__c, '
        + 'Template_Id__c, Template_Name__c, Subject__c, Body__c, Period_Mode__c, Period__c, Period_Unit__c, Detail__c, '
        + 'Bcc_Self__c, Notify_Email__c, Job_Id__c, Last_Result__c, Last_Error__c, CreatedDate';

    public class ScheduleException extends Exception {}

    // ---------- הגדרות ----------

    public static Boolean pausedAll() {
        HTL_Bulk_Schedule_Settings__c s = HTL_Bulk_Schedule_Settings__c.getOrgDefaults();
        return s != null && s.Paused__c == true;
    }

    public static Integer defaultMax() {
        HTL_Bulk_Schedule_Settings__c s = HTL_Bulk_Schedule_Settings__c.getOrgDefaults();
        return s == null || s.Default_Max__c == null ? DEFAULT_MAX : s.Default_Max__c.intValue();
    }

    public static void setPausedAll(Boolean paused) {
        HTL_Bulk_Schedule_Settings__c s = HTL_Bulk_Schedule_Settings__c.getOrgDefaults();
        if (s == null) s = new HTL_Bulk_Schedule_Settings__c(SetupOwnerId = UserInfo.getOrganizationId());
        s.Paused__c = paused == true;
        upsert s;
    }

    public static Integer maxFor(HTL_Bulk_Schedule__c s) {
        return s.Max_Recipients__c == null ? defaultMax() : s.Max_Recipients__c.intValue();
    }

    // ---------- הרצה ----------

    public static List<HTL_Bulk_Schedule__c> load(Set<Id> ids) {
        return Database.queryWithBinds('SELECT ' + FIELDS + ' FROM HTL_Bulk_Schedule__c WHERE Id IN :ids',
            new Map<String, Object>{ 'ids' => ids }, AccessLevel.SYSTEM_MODE);
    }

    /** כל התזמונים של המשתמש הנוכחי שהגיע מועדם. נעילת השורות מונעת הרצה כפולה כשהעבודה היומית והחד פעמית נופלות יחד. */
    public static void runDue() {
        if (pausedAll()) return;
        List<HTL_Bulk_Schedule__c> due = Database.queryWithBinds(
            'SELECT ' + FIELDS + ' FROM HTL_Bulk_Schedule__c WHERE OwnerId = :me AND Status__c = :active AND Next_Run__c <= :now LIMIT 10 FOR UPDATE',
            new Map<String, Object>{ 'me' => UserInfo.getUserId(), 'active' => S_ACTIVE, 'now' => Datetime.now() },
            AccessLevel.SYSTEM_MODE);
        for (HTL_Bulk_Schedule__c s : due) run(s, false);
    }

    public class Outcome {
        @AuraEnabled public Id bulkId;
        @AuraEnabled public Boolean held = false;
        @AuraEnabled public String message;
    }

    /**
     * הרצה אחת. מעל התקרה (בלי confirmed) ההרצה נעצרת ומחכה לאישור. כשל לא חוזר על עצמו כל שעה:
     * תזמון מחזורי מתקדם למועד הבא, וחד פעמי מושהה עד שמתקנים אותו.
     */
    public static Outcome run(HTL_Bulk_Schedule__c s, Boolean confirmed) {
        Outcome o = new Outcome();
        Datetime runAt = Datetime.now();
        Savepoint sp = Database.setSavepoint();
        try {
            HtlBulkRequestController.Request req = buildRequest(s, Date.today());
            Integer n = req.caseIds.size();
            Integer max = maxFor(s);
            if (confirmed != true && n > max) {
                s.Status__c = S_HELD;
                s.Pending_Count__c = n;
                s.Last_Result__c = ('ממתין לאישור: ' + n + ' בקשות, מעל התקרה ' + max).left(255);
                abort(s.Job_Id__c);
                s.Job_Id__c = null;
                update s;
                o.held = true;
                o.message = s.Last_Result__c;
                notify(s, 'תזמון ממתין לאישור: ' + s.Name,
                    'התזמון "' + s.Name + '" היה אמור לשלוח עכשיו בקשה ל-' + n + ' רשויות, מעל התקרה שנקבעה (' + max + ').\n'
                    + 'לא נשלח דבר. כדי לשלוח, היכנס/י ללשונית "תזמון בקשות" ולחץ/י "אשר ושלח".\n' + link(s.Id));
                return o;
            }
            if (n == 0) throw new ScheduleException('אין בקשות מתוזמנות לשליחה (כל הבקשות של התזמון בוטלו או נשלחו).');
            // submit ולא send: AuraHandledException מחוץ להקשר Aura היא LimitException שאי אפשר לתפוס
            o.bulkId = HtlBulkRequestController.submit(req);
            update new HTL_Bulk_Request__c(Id = o.bulkId, Schedule__c = s.Id);
            s.Last_Run__c = runAt;
            s.Last_Result__c = ('נשלחה בקשה רוחבית ל-' + n + ' רשויות').left(255);
            // הבקשות של ההרצה הבאה נוצרות כשהשליחה מסתיימת (afterBulkUpdate), אחרי שהבקשות של ההרצה הזו כבר אינן "מתוזמנת"
            s.Last_Error__c = null;
            s.Pending_Count__c = null;
            advance(s);
            scheduleNext(s);
            update s;
            o.message = s.Last_Result__c;
        } catch (Exception e) {
            Database.rollback(sp);
            String msg = e.getMessage();
            s.Last_Run__c = runAt;
            s.Last_Result__c = 'ההרצה נכשלה';
            s.Last_Error__c = msg;
            s.Pending_Count__c = null;
            if (months(s.Frequency__c) == 0) {
                s.Status__c = S_PAUSED;
            } else {
                advance(s);
                scheduleNext(s);
            }
            update s;
            o.message = msg;
            notify(s, 'הרצת תזמון נכשלה: ' + s.Name,
                'ההרצה של התזמון "' + s.Name + '" נכשלה ולא נשלח דבר.\nהשגיאה: ' + msg + '\n'
                + (s.Status__c == S_PAUSED ? 'התזמון הושהה.' : 'ההרצה הבאה: ' + fmt(s.Next_Run__c)) + '\n' + link(s.Id));
        }
        return o;
    }

    /**
     * הבקשה שתישלח בהרצה בתאריך runDate: התקופה המחושבת, הנוסח והקבצים של התזמון.
     * לתזמון שמור נשלחות הבקשות המתוזמנות שלו (caseIds): הנוסח והקבצים של כל Case גוברים. לפני שמירה ראשונה: לפי הבחירה.
     */
    public static HtlBulkRequestController.Request buildRequest(HTL_Bulk_Schedule__c s, Date runDate) {
        String period = periodText(s, runDate);
        HtlBulkRequestController.Request req = new HtlBulkRequestController.Request();
        req.caseIds = new List<Id>();
        if (s.Id == null) {
            req.accountIds = accountIds(s);
        } else {
            req.accountIds = new List<Id>();
            for (Case c : HtlBulkScheduleCases.scheduled(new Set<Id>{ s.Id })) {
                req.caseIds.add(c.Id);
                req.accountIds.add(c.AccountId);
            }
        }
        req.subject = fill(s.Subject__c, period);
        req.body = fill(s.Body__c, period);
        req.period = period;
        req.detail = s.Detail__c;
        req.templateId = s.Template_Id__c;
        req.bcc = s.Bcc_Self__c;
        req.contentDocumentIds = s.Id == null ? new List<Id>() : documentIds(s.Id);
        return req;
    }

    /** לפי סוג: רק רשויות עם כתובת ממונה, כפי שהן במועד ההרצה (רשות חדשה מהסוג נכנסת). רשימה קבועה: כפי שנבחרה. */
    public static List<Id> accountIds(HTL_Bulk_Schedule__c s) {
        List<Id> ids = new List<Id>();
        if (s.Selection_Mode__c == SEL_FIXED) {
            for (String part : splitList(s.Account_Ids__c)) {
                try {
                    ids.add(Id.valueOf(part));
                } catch (Exception e) {
                    // לא מזהה של רשות
                }
            }
            return ids;
        }
        List<String> types = splitList(s.Account_Types__c);
        if (types.isEmpty()) throw new ScheduleException('לא נבחרו סוגי רשויות.');
        for (HtlBulkRequestController.Authority a : HtlBulkRequestController.searchAuthorities(types, null, true)) ids.add(a.id);
        return ids;
    }

    public static List<String> splitList(String value) {
        List<String> out = new List<String>();
        if (String.isBlank(value)) return out;
        for (String p : value.split('[;\\n,]')) {
            if (String.isNotBlank(p)) out.add(p.trim());
        }
        return out;
    }

    public static List<Id> documentIds(Id scheduleId) {
        List<Id> out = new List<Id>();
        for (ContentDocumentLink l : [SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = :scheduleId]) {
            out.add(l.ContentDocumentId);
        }
        return out;
    }

    public static String fill(String text, String period) {
        if (text == null || period == null) return text;
        return text.replace(PH_PERIOD, period);
    }

    // ---------- מועדים ----------

    public static Integer months(String frequency) {
        switch on frequency {
            when 'חודשי' { return 1; }
            when 'רבעוני' { return 3; }
            when 'חצי שנתי' { return 6; }
            when 'שנתי' { return 12; }
            when else { return 0; }
        }
    }

    /** מקדם את ההרצה הבאה אחרי עכשיו (מדלג על הרצות שהוחמצו). חד פעמי מסתיים. */
    public static void advance(HTL_Bulk_Schedule__c s) {
        Integer m = months(s.Frequency__c);
        if (m == 0) {
            s.Status__c = S_DONE;
            s.Next_Run__c = null;
            return;
        }
        Integer day = s.Day_Of_Month__c == null ? s.Next_Run__c.day() : s.Day_Of_Month__c.intValue();
        Datetime next = s.Next_Run__c;
        while (next <= Datetime.now()) next = addMonths(next, m, day);
        s.Next_Run__c = next;
        if (s.Status__c == S_HELD) s.Status__c = S_ACTIVE;
    }

    /** אותה שעה, אותו יום בחודש (או היום האחרון בחודש קצר). לפי אזור הזמן של המשתמש. */
    public static Datetime addMonths(Datetime dt, Integer m, Integer day) {
        Date d = dt.date().addMonths(m);
        Integer dd = Math.min(day, Date.daysInMonth(d.year(), d.month()));
        return Datetime.newInstance(Date.newInstance(d.year(), d.month(), dd), dt.time());
    }

    public static String periodText(HTL_Bulk_Schedule__c s, Date runDate) {
        if (s.Period_Mode__c == P_FIXED) return String.isBlank(s.Period__c) ? null : s.Period__c.trim();
        if (s.Period_Mode__c == P_PREV) return previousPeriod(s.Period_Unit__c, runDate);
        return null;
    }

    /** התקופה השלמה האחרונה לפני התאריך. למשל 5.10.2026 ברבעון: "רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)". */
    public static String previousPeriod(String unit, Date d) {
        Integer len = unit == 'חודש' ? 1 : (unit == 'חצי שנה' ? 6 : (unit == 'שנה' ? 12 : 3));
        Integer idx = (d.month() - 1) / len;
        Date start = Date.newInstance(d.year(), idx * len + 1, 1).addMonths(-len);
        Date last = start.addMonths(len).addDays(-1);
        Integer y = start.year();
        Integer k = (start.month() - 1) / len;
        String name;
        if (len == 1) name = MONTHS[start.month() - 1] + ' ' + y;
        else if (len == 3) name = 'רבעון ' + QUARTERS[k] + ' ' + y;
        else if (len == 6) name = 'חציון ' + (k == 0 ? 'ראשון ' : 'שני ') + y;
        else name = 'שנת ' + y;
        return name + ' (' + fmt(start) + ' עד ' + fmt(last) + ')';
    }

    static String fmt(Date d) {
        return d.day() + '.' + d.month() + '.' + d.year();
    }

    public static String fmt(Datetime dt) {
        return dt == null ? '' : dt.format('d.M.yyyy HH:mm');
    }

    // ---------- עבודות מתוזמנות ----------

    /**
     * עבודה חד פעמית במועד ההרצה הבאה. רצה בשם המשתמש הנוכחי, ולכן נקבעת רק כשהוא בעל התזמון;
     * אחרת התזמון ירוץ בבדיקה היומית של בעליו.
     */
    public static void scheduleNext(HTL_Bulk_Schedule__c s) {
        abort(s.Job_Id__c);
        s.Job_Id__c = null;
        if (s.Status__c != S_ACTIVE || s.Next_Run__c == null || s.Next_Run__c <= Datetime.now()) return;
        if (s.OwnerId != null && s.OwnerId != UserInfo.getUserId()) return;
        Datetime t = s.Next_Run__c;
        String cron = '0 ' + t.minute() + ' ' + t.hour() + ' ' + t.day() + ' ' + t.month() + ' ? ' + t.year();
        String name = (JOB_PREFIX + ' ' + s.Name).left(60) + ' ' + t.format('yyyy-MM-dd HH:mm') + ' ' + System.currentTimeMillis();
        s.Job_Id__c = System.schedule(name, cron, new HtlBulkScheduleJob());
    }

    /** בדיקה יומית לכל שולח, שתופסת הרצות שהוחמצו (למשל אחרי "השהה הכול"). שם העבודה ייחודי, ולכן היא נוצרת פעם אחת. */
    public static void ensureDaily() {
        String name = dailyName();
        try {
            if (![SELECT Id FROM CronTrigger WHERE CronJobDetail.Name = :name].isEmpty()) return;
            System.schedule(name, DAILY_CRON, new HtlBulkScheduleJob());
        } catch (Exception e) {
            // כבר קיימת (מירוץ בין שתי שמירות)
        }
    }

    public static String dailyName() {
        return JOB_PREFIX + ' daily 08:00 - ' + UserInfo.getUserName();
    }

    public static void abort(String jobId) {
        if (String.isBlank(jobId)) return;
        try {
            System.abortJob(jobId);
        } catch (Exception e) {
            // העבודה כבר רצה או בוטלה
        }
    }

    // ---------- הודעות ----------

    /** אחרי שהשליחה של הרצה מתוזמנת מסתיימת: מעדכן את התזמון ושולח לשולח את התוצאה. לעולם לא זורק. */
    public static void afterBulkUpdate(List<HTL_Bulk_Request__c> rows, Map<Id, HTL_Bulk_Request__c> old) {
        try {
            Map<Id, HTL_Bulk_Request__c> done = new Map<Id, HTL_Bulk_Request__c>();
            for (HTL_Bulk_Request__c br : rows) {
                HTL_Bulk_Request__c before = old.get(br.Id);
                if (br.Schedule__c != null && before.Status__c == BR_SENDING && br.Status__c != BR_SENDING) done.put(br.Schedule__c, br);
            }
            if (done.isEmpty()) return;
            List<HTL_Bulk_Schedule__c> updates = new List<HTL_Bulk_Schedule__c>();
            for (HTL_Bulk_Schedule__c s : load(done.keySet())) {
                HTL_Bulk_Request__c br = done.get(s.Id);
                String counts = 'נשלחו ' + n(br.Sent_Count__c) + ', נכשלו ' + n(br.Failed_Count__c) + ', ללא כתובת ' + n(br.Missing_Email_Count__c);
                updates.add(new HTL_Bulk_Schedule__c(Id = s.Id, Last_Result__c = (br.Name + ' ' + br.Status__c + ': ' + counts).left(255)));
                notify(s, 'תזמון "' + s.Name + '": ' + br.Status__c + ' (' + n(br.Sent_Count__c) + ' רשויות)',
                    'התזמון "' + s.Name + '" שלח את הבקשה הרוחבית ' + br.Name + '.\n'
                    + 'מצב: ' + br.Status__c + '\n' + counts + '\n'
                    + (String.isBlank(br.Errors__c) ? '' : 'שגיאות:\n' + br.Errors__c.left(2000) + '\n')
                    + (String.isBlank(br.Missing_Email__c) ? '' : 'רשויות ללא כתובת:\n' + br.Missing_Email__c.left(2000) + '\n')
                    + 'הבקשה הרוחבית: ' + link(br.Id) + '\n'
                    + (s.Next_Run__c == null ? 'אין הרצות נוספות.' : 'ההרצה הבאה: ' + fmt(s.Next_Run__c)));
            }
            update updates;
            for (HTL_Bulk_Schedule__c s : load(done.keySet())) {
                if (s.Status__c != S_DONE && s.Next_Run__c != null) HtlBulkScheduleCases.sync(s, null);
            }
        } catch (Exception e) {
            System.debug(LoggingLevel.ERROR, 'HtlBulkScheduleService.afterBulkUpdate: ' + e.getMessage());
        }
    }

    static Integer n(Decimal d) {
        return d == null ? 0 : d.intValue();
    }

    @TestVisible static Integer notificationsSent = 0;

    static void notify(HTL_Bulk_Schedule__c s, String subject, String body) {
        try {
            Messaging.SingleEmailMessage m = new Messaging.SingleEmailMessage();
            if (String.isNotBlank(s.Notify_Email__c)) m.setToAddresses(new List<String>{ s.Notify_Email__c.trim() });
            else m.setTargetObjectId(s.OwnerId);
            m.setSaveAsActivity(false);
            m.setUseSignature(false);
            m.setCharset('UTF-8');
            m.setSubject(subject.left(255));
            m.setPlainTextBody(body);
            Messaging.sendEmail(new List<Messaging.SingleEmailMessage>{ m }, false);
            notificationsSent++;
        } catch (Exception e) {
            System.debug(LoggingLevel.ERROR, 'HtlBulkScheduleService.notify: ' + e.getMessage());
        }
    }

    static String link(Id recordId) {
        return URL.getOrgDomainUrl().toExternalForm() + '/' + recordId;
    }
}
