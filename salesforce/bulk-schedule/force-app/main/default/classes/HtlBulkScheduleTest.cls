@IsTest
private class HtlBulkScheduleTest {

    static final String TYPE = 'סוג לבדיקת תזמון';

    @TestSetup
    static void setup() {
        Account a1 = new Account(Name = 'עיריית תזמון א', Type = TYPE);
        Account a2 = new Account(Name = 'עיריית תזמון ב', Type = TYPE);
        Account noMail = new Account(Name = 'מועצת תזמון בלי ממונה', Type = TYPE);
        insert new List<Account>{ a1, a2, noMail };
        insert new List<Contact>{
            new Contact(LastName = 'ממונה א', Email = 'foi@a.example.org', AccountId = a1.Id, Title = 'ממונה על חוק חופש המידע'),
            new Contact(LastName = 'ממונה ב', Email = 'foi@b.example.org', AccountId = a2.Id, Title = 'ממונה על חוק חופש המידע')
        };
    }

    static User htlUser() {
        return [SELECT Id FROM User WHERE Id = :HtlEmailRouter.htlUserId()];
    }

    static HtlBulkScheduleController.Draft draft(String frequency) {
        HtlBulkScheduleController.Draft d = new HtlBulkScheduleController.Draft();
        d.name = 'יומנים רבעוני';
        d.frequency = frequency;
        d.nextRun = Datetime.now().addHours(2);
        d.selectionMode = HtlBulkScheduleService.SEL_TYPES;
        d.types = new List<String>{ TYPE };
        d.subject = 'יומני פגישות {תקופה}';
        d.body = 'שלום {ממונה},\nמבקשים את היומנים של {רשות} לתקופה {תקופה}.';
        d.periodMode = HtlBulkScheduleService.P_PREV;
        d.bcc = false;
        return d;
    }

    static HTL_Bulk_Schedule__c load(Id id) {
        return HtlBulkScheduleService.load(new Set<Id>{ id })[0];
    }

    @IsTest
    static void periods() {
        System.assertEquals('רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)', HtlBulkScheduleService.previousPeriod('רבעון', Date.newInstance(2026, 10, 5)));
        System.assertEquals('רבעון רביעי 2025 (1.10.2025 עד 31.12.2025)', HtlBulkScheduleService.previousPeriod('רבעון', Date.newInstance(2026, 1, 5)));
        System.assertEquals('דצמבר 2026 (1.12.2026 עד 31.12.2026)', HtlBulkScheduleService.previousPeriod('חודש', Date.newInstance(2027, 1, 1)));
        System.assertEquals('חציון ראשון 2026 (1.1.2026 עד 30.6.2026)', HtlBulkScheduleService.previousPeriod('חצי שנה', Date.newInstance(2026, 7, 5)));
        System.assertEquals('חציון שני 2025 (1.7.2025 עד 31.12.2025)', HtlBulkScheduleService.previousPeriod('חצי שנה', Date.newInstance(2026, 3, 1)));
        System.assertEquals('שנת 2025 (1.1.2025 עד 31.12.2025)', HtlBulkScheduleService.previousPeriod('שנה', Date.newInstance(2026, 1, 15)));

        HTL_Bulk_Schedule__c s = new HTL_Bulk_Schedule__c(Period_Mode__c = HtlBulkScheduleService.P_FIXED, Period__c = ' 2025 ');
        System.assertEquals('2025', HtlBulkScheduleService.periodText(s, Date.today()));
        s.Period_Mode__c = HtlBulkScheduleService.P_NONE;
        System.assertEquals(null, HtlBulkScheduleService.periodText(s, Date.today()));
    }

    @IsTest
    static void monthsAndAdvance() {
        Datetime jan31 = Datetime.newInstance(2026, 1, 31, 9, 0, 0);
        Datetime feb = HtlBulkScheduleService.addMonths(jan31, 1, 31);
        System.assertEquals(28, feb.day());
        System.assertEquals(9, feb.hour());
        System.assertEquals(31, HtlBulkScheduleService.addMonths(feb, 1, 31).day());
        System.assertEquals(3, HtlBulkScheduleService.months('רבעוני'));
        System.assertEquals(0, HtlBulkScheduleService.months(HtlBulkScheduleService.F_ONCE));

        HTL_Bulk_Schedule__c s = new HTL_Bulk_Schedule__c(Frequency__c = 'רבעוני', Next_Run__c = Datetime.now().addDays(-200),
                                                          Day_Of_Month__c = 5, Status__c = HtlBulkScheduleService.S_HELD);
        HtlBulkScheduleService.advance(s);
        System.assert(s.Next_Run__c > Datetime.now());
        System.assertEquals(5, s.Next_Run__c.day());
        System.assertEquals(HtlBulkScheduleService.S_ACTIVE, s.Status__c);

        HTL_Bulk_Schedule__c once = new HTL_Bulk_Schedule__c(Frequency__c = HtlBulkScheduleService.F_ONCE, Next_Run__c = Datetime.now());
        HtlBulkScheduleService.advance(once);
        System.assertEquals(HtlBulkScheduleService.S_DONE, once.Status__c);
        System.assertEquals(null, once.Next_Run__c);
    }

    @IsTest
    static void saveDryRunRunAndNotify() {
        System.runAs(htlUser()) {
            Test.startTest();
            Id id = HtlBulkScheduleController.save(draft('רבעוני'));
            HTL_Bulk_Schedule__c s = load(id);
            System.assertEquals(HtlBulkScheduleService.S_ACTIVE, s.Status__c);
            System.assertNotEquals(null, s.Job_Id__c, 'an exact job is scheduled for the next run');
            System.assertEquals('רבעון', s.Period_Unit__c);
            System.assertEquals(1, [SELECT COUNT() FROM CronTrigger WHERE CronJobDetail.Name = :HtlBulkScheduleService.dailyName()]);

            HtlBulkScheduleController.State st = HtlBulkScheduleController.getState();
            System.assertEquals(1, st.schedules.size());
            System.assert(st.schedules[0].isMine);
            System.assert(st.canSchedule);

            HtlBulkScheduleController.DryRun dry = HtlBulkScheduleController.dryRun(id);
            System.assertEquals(2, dry.count, 'only authorities with an address are selected by type');
            System.assertEquals(false, dry.overMax);
            System.assert(dry.preview.subject.contains('רבעון'), dry.preview.subject);
            // בשמירה נוצר Case "מתוזמנת" לכל רשות עם כתובת, בלי תאריך בקשה ובלי מועד לפי החוק
            List<Case> sched = [SELECT Status, Request_d__c, HTL_Legal_Deadline__c, HTL_Deadline_Status__c, Subject, Description,
                                       HTL_Scheduled_Send__c, OwnerId FROM Case WHERE HTL_Bulk_Schedule__c = :id];
            System.assertEquals(2, sched.size(), 'the dry run creates nothing beyond the scheduled requests');
            for (Case c : sched) {
                System.assertEquals(HtlBulkScheduleCases.S_SCHEDULED, c.Status);
                System.assertEquals(null, c.Request_d__c);
                System.assertEquals(null, c.HTL_Legal_Deadline__c);
                System.assertEquals('מתוזמנת', c.HTL_Deadline_Status__c);
                System.assertEquals(s.Next_Run__c, c.HTL_Scheduled_Send__c);
                System.assert(c.Subject.startsWith(HtlBulkRequestController.SUBJECT_PREFIX) && c.Subject.contains('רבעון'), c.Subject);
                System.assert(c.Description.contains('עיריית תזמון') && !c.Description.contains('{'), c.Description);
            }
            System.assertEquals(2, HtlBulkScheduleController.getDetail(id).cases.size());
            HTL_Bulk_Schedule__c prefixed = new HTL_Bulk_Schedule__c(Subject__c = HtlBulkRequestController.SUBJECT_PREFIX + 'נושא');
            System.assertEquals(HtlBulkRequestController.SUBJECT_PREFIX + 'נושא', HtlBulkScheduleCases.subject(prefixed, Date.today()));

            HtlBulkScheduleService.Outcome o = HtlBulkScheduleController.runNow(id);
            System.assertNotEquals(null, o.bulkId, o.message);
            Test.stopTest();

            HTL_Bulk_Request__c br = [SELECT Schedule__c, Status__c, Sent_Count__c, Period__c, Subject__c FROM HTL_Bulk_Request__c WHERE Id = :o.bulkId];
            System.assertEquals(id, br.Schedule__c);
            System.assertEquals(2, br.Sent_Count__c);
            System.assert(br.Subject__c.contains(br.Period__c), br.Subject__c);
            for (Case c : [SELECT Status, Request_d__c, HTL_Bulk_Schedule__c FROM Case WHERE HTL_Bulk_Request__c = :o.bulkId]) {
                System.assertEquals(HtlEmailRouter.S_SENT, c.Status, 'sent from the scheduled Case');
                System.assertEquals(Date.today(), c.Request_d__c);
            }
            System.assertEquals(2, [SELECT COUNT() FROM Case WHERE HTL_Bulk_Request__c = :o.bulkId]);

            s = load(id);
            System.assert(s.Last_Result__c.contains('נשלחו 2'), s.Last_Result__c);
            System.assert(s.Next_Run__c > Datetime.now());
            // אחרי השליחה נוצרות הבקשות של ההרצה הבאה, עם התקופה ומועד השליחה שלה
            List<Case> next = [SELECT HTL_Scheduled_Send__c, HTL_Bulk_Request__c FROM Case
                               WHERE HTL_Bulk_Schedule__c = :id AND Status = :HtlBulkScheduleCases.S_SCHEDULED];
            System.assertEquals(2, next.size());
            System.assertEquals(s.Next_Run__c, next[0].HTL_Scheduled_Send__c);
            System.assertEquals(null, next[0].HTL_Bulk_Request__c);
            System.assertEquals(4, [SELECT COUNT() FROM Case WHERE HTL_Bulk_Schedule__c = :id], 'sending used the existing Cases');

            HtlBulkScheduleController.Detail d = HtlBulkScheduleController.getDetail(id);
            System.assertEquals(1, d.history.size());
            System.assertEquals(2, d.history[0].sent);
            System.assertEquals(TYPE, d.draft.types[0]);
        }
    }

    @IsTest
    static void heldAboveMaxThenApproved() {
        System.runAs(htlUser()) {
            HTL_Bulk_Schedule__c s = new HTL_Bulk_Schedule__c(Name = 'עם תקרה', Status__c = HtlBulkScheduleService.S_ACTIVE,
                Frequency__c = HtlBulkScheduleService.F_ONCE, Next_Run__c = Datetime.now().addMinutes(-5),
                Selection_Mode__c = HtlBulkScheduleService.SEL_FIXED, Max_Recipients__c = 1, Subject__c = 'בדיקה', Body__c = 'נוסח',
                Account_Ids__c = String.join(new List<Id>(new Map<Id, Account>([SELECT Id FROM Account WHERE Type = :TYPE]).keySet()), ';'),
                Notify_Email__c = 'notify@example.org');
            insert s;
            HtlBulkScheduleCases.sync(load(s.Id), null);
            System.assertEquals(2, [SELECT COUNT() FROM Case WHERE HTL_Bulk_Schedule__c = :s.Id], 'no Case for an authority without an address');
            Test.startTest();
            new HtlBulkScheduleJob().execute(null);
            s = load(s.Id);
            System.assertEquals(HtlBulkScheduleService.S_HELD, s.Status__c);
            System.assertEquals(2, s.Pending_Count__c);
            System.assertEquals(0, [SELECT COUNT() FROM HTL_Bulk_Request__c]);
            System.assertEquals(1, HtlBulkScheduleService.notificationsSent);

            HtlBulkScheduleService.Outcome o = HtlBulkScheduleController.runNow(s.Id);
            System.assertNotEquals(null, o.bulkId, o.message);
            Test.stopTest();
            s = load(s.Id);
            System.assertEquals(HtlBulkScheduleService.S_DONE, s.Status__c);
            HTL_Bulk_Request__c br = [SELECT Sent_Count__c, Missing_Email_Count__c FROM HTL_Bulk_Request__c WHERE Id = :o.bulkId];
            System.assertEquals(2, br.Sent_Count__c);
            System.assertEquals(0, [SELECT COUNT() FROM Case WHERE HTL_Bulk_Schedule__c = :s.Id AND Status = :HtlBulkScheduleCases.S_SCHEDULED],
                'a one-time schedule leaves no scheduled requests');
        }
    }

    @IsTest
    static void failurePausesOneTime() {
        System.runAs(htlUser()) {
            HTL_Bulk_Schedule__c s = new HTL_Bulk_Schedule__c(Name = 'בלי רשויות', Status__c = HtlBulkScheduleService.S_ACTIVE,
                Frequency__c = HtlBulkScheduleService.F_ONCE, Next_Run__c = Datetime.now().addMinutes(-5),
                Selection_Mode__c = HtlBulkScheduleService.SEL_FIXED, Account_Ids__c = 'not-an-id', Subject__c = 'בדיקה', Body__c = 'נוסח');
            HTL_Bulk_Schedule__c monthly = s.clone();
            monthly.Name = 'חודשי בלי סוגים';
            monthly.Frequency__c = 'חודשי';
            monthly.Selection_Mode__c = HtlBulkScheduleService.SEL_TYPES;
            insert new List<HTL_Bulk_Schedule__c>{ s, monthly };
            HtlBulkScheduleService.runDue();
            s = load(s.Id);
            System.assertEquals(HtlBulkScheduleService.S_PAUSED, s.Status__c);
            System.assertNotEquals(null, s.Last_Error__c);
            monthly = load(monthly.Id);
            System.assertEquals(HtlBulkScheduleService.S_ACTIVE, monthly.Status__c);
            System.assert(monthly.Next_Run__c > Datetime.now(), 'a failed recurring run moves on to the next date');

            // חידוש תזמון חד פעמי שמועדו עבר דורש מועד חדש
            try {
                HtlBulkScheduleController.setPaused(s.Id, false);
                System.assert(false, 'expected an error');
            } catch (AuraHandledException e) {
                System.assert(e.getMessage().contains('עבר'), e.getMessage());
            }
        }
    }

    @IsTest
    static void pauseAllStopsRuns() {
        System.runAs(htlUser()) {
            HtlBulkScheduleController.setPausedAll(true);
            System.assert(HtlBulkScheduleService.pausedAll());
            HTL_Bulk_Schedule__c s = new HTL_Bulk_Schedule__c(Name = 'מושהה', Status__c = HtlBulkScheduleService.S_ACTIVE,
                Frequency__c = HtlBulkScheduleService.F_ONCE, Next_Run__c = Datetime.now().addMinutes(-5),
                Selection_Mode__c = HtlBulkScheduleService.SEL_TYPES, Account_Types__c = TYPE, Subject__c = 'בדיקה', Body__c = 'נוסח');
            insert s;
            HtlBulkScheduleService.runDue();
            System.assertEquals(HtlBulkScheduleService.S_ACTIVE, load(s.Id).Status__c);
            try {
                HtlBulkScheduleController.runNow(s.Id);
                System.assert(false, 'expected an error');
            } catch (AuraHandledException e) {
                System.assert(e.getMessage().contains('מושהים'), e.getMessage());
            }
            HtlBulkScheduleController.setPausedAll(false);
            System.assert(!HtlBulkScheduleService.pausedAll());
        }
    }

    @IsTest
    static void editPauseResumeFilesDelete() {
        System.runAs(htlUser()) {
            HtlBulkScheduleController.Draft d = draft('חודשי');
            d.selectionMode = HtlBulkScheduleService.SEL_FIXED;
            d.accountIds = new List<Id>{ [SELECT Id FROM Account WHERE Name = 'עיריית תזמון א'].Id };
            ContentVersion v = new ContentVersion(Title = 'נספח', PathOnClient = 'a.txt', VersionData = Blob.valueOf('x'));
            insert v;
            d.contentDocumentIds = new List<Id>{ [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :v.Id].ContentDocumentId };
            Id id = HtlBulkScheduleController.save(d);

            HtlBulkScheduleController.Detail det = HtlBulkScheduleController.getDetail(id);
            System.assertEquals(1, det.accounts.size());
            System.assertEquals(1, det.files.size());
            System.assertEquals(1, HtlBulkScheduleService.buildRequest(load(id), Date.today()).contentDocumentIds.size());

            Case sc = [SELECT Id, Subject, Description FROM Case WHERE HTL_Bulk_Schedule__c = :id];
            // נוסח שלא נערך ב-Case מתעדכן מהתזמון; נוסח שנערך ידנית נשמר
            update new Case(Id = sc.Id, Description = 'נערך ידנית');
            d.id = id;
            d.name = 'שם חדש';
            d.subject = 'נושא חדש';
            d.body = 'נוסח חדש';
            d.nextRun = Datetime.now().addDays(3);
            HtlBulkScheduleController.save(d);
            System.assertEquals('שם חדש', load(id).Name);
            sc = [SELECT Subject, Description, HTL_Scheduled_Send__c FROM Case WHERE Id = :sc.Id];
            System.assertEquals(HtlBulkRequestController.subjectFor('נושא חדש'), sc.Subject);
            System.assertEquals('נערך ידנית', sc.Description);
            System.assertEquals(load(id).Next_Run__c, sc.HTL_Scheduled_Send__c);

            // רשות שנוספה מקבלת בקשה, רשות שהוסרה מתבטלת
            d.accountIds = new List<Id>{ [SELECT Id FROM Account WHERE Name = 'עיריית תזמון ב'].Id };
            HtlBulkScheduleController.save(d);
            Case dropped = [SELECT Status, close_reason__c FROM Case WHERE Id = :sc.Id];
            System.assertEquals(HtlBulkScheduleCases.S_CLOSED, dropped.Status);
            System.assertEquals(HtlBulkScheduleCases.R_CANCELLED, dropped.close_reason__c);
            System.assertEquals(1, HtlBulkScheduleController.getDetail(id).cases.size());

            HtlBulkScheduleController.setPaused(id, true);
            HTL_Bulk_Schedule__c s = load(id);
            System.assertEquals(HtlBulkScheduleService.S_PAUSED, s.Status__c);
            System.assertEquals(null, s.Job_Id__c);
            HtlBulkScheduleController.setPaused(id, false);
            s = load(id);
            System.assertEquals(HtlBulkScheduleService.S_ACTIVE, s.Status__c);
            System.assertNotEquals(null, s.Job_Id__c);

            HtlBulkScheduleController.removeFile(id, det.files[0].documentId);
            System.assertEquals(0, HtlBulkScheduleController.getDetail(id).files.size());

            HtlBulkScheduleController.remove(id);
            System.assertEquals(0, [SELECT COUNT() FROM HTL_Bulk_Schedule__c]);
            System.assertEquals(0, [SELECT COUNT() FROM Case WHERE Status = :HtlBulkScheduleCases.S_SCHEDULED], 'deleting cancels its scheduled requests');
        }
    }

    @IsTest
    static void casePreviewAndTestSend() {
        System.runAs(htlUser()) {
            HtlBulkScheduleController.Draft d = draft(HtlBulkScheduleService.F_ONCE);
            d.selectionMode = HtlBulkScheduleService.SEL_FIXED;
            d.accountIds = new List<Id>{ [SELECT Id FROM Account WHERE Name = 'עיריית תזמון א'].Id };
            Id id = HtlBulkScheduleController.save(d);
            Case c = [SELECT Id, Subject FROM Case WHERE HTL_Bulk_Schedule__c = :id];
            update new Case(Id = c.Id, Description = 'נוסח שנערך ב-Case');
            ContentVersion v = new ContentVersion(Title = 'אישור תשלום', PathOnClient = 'receipt.pdf', VersionData = Blob.valueOf('x'), FirstPublishLocationId = c.Id);
            insert v;

            HtlScheduledCaseController.CasePreview p = HtlScheduledCaseController.preview(c.Id);
            System.assertEquals(c.Subject, p.subject);
            System.assertEquals('foi@a.example.org', p.toAddress);
            System.assertEquals(HtlBulkRequestController.HTL_FROM, p.fromAddress);
            System.assert(p.html.contains('נוסח שנערך ב-Case'), p.html);
            System.assertEquals(1, p.files.size());
            System.assert(p.files[0].startsWith('אישור תשלום'), p.files[0]);
            System.assertEquals(id, p.scheduleId);
            System.assert(p.canTestSend);

            Test.startTest();
            Id bulkId = HtlScheduledCaseController.testSend(c.Id);
            Test.stopTest();
            System.assertEquals(1, [SELECT Sent_Count__c FROM HTL_Bulk_Request__c WHERE Id = :bulkId].Sent_Count__c);
            Case after = [SELECT Status, Request_d__c FROM Case WHERE Id = :c.Id];
            System.assertEquals(HtlBulkScheduleCases.S_SCHEDULED, after.Status, 'a test send leaves the request scheduled');
            System.assertEquals(null, after.Request_d__c);

            HtlBulkScheduleController.remove(id);
            try {
                HtlScheduledCaseController.preview(c.Id);
                System.assert(false, 'expected an error');
            } catch (AuraHandledException e) {
                System.assert(e.getMessage().contains('אינה מתוזמנת'), e.getMessage());
            }
        }
    }

    @IsTest
    static void validation() {
        System.runAs(htlUser()) {
            HtlBulkScheduleController.Draft d = draft(HtlBulkScheduleService.F_ONCE);
            d.nextRun = Datetime.now().addMinutes(-1);
            assertError(d, 'בעתיד');
            d = draft(HtlBulkScheduleService.F_ONCE);
            d.body = null;
            assertError(d, 'הרצת הניסיון');
            d = draft(HtlBulkScheduleService.F_ONCE);
            d.notifyEmail = 'לא מייל';
            assertError(d, 'אינה תקינה');
            d = draft(HtlBulkScheduleService.F_ONCE);
            d.types = new List<String>();
            assertError(d, 'סוגי רשויות');
        }
        // מי שאינו שולח לא יוצר תזמונים
        Profile p = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1];
        User other = new User(Alias = 'schtst', Email = 'other@example.com', EmailEncodingKey = 'UTF-8', LastName = 'בדיקה',
            LanguageLocaleKey = 'en_US', LocaleSidKey = 'iw_IL', ProfileId = p.Id, TimeZoneSidKey = 'Asia/Jerusalem',
            Username = 'bulk-schedule-other-' + System.currentTimeMillis() + '@example.com');
        insert other;
        System.runAs(other) {
            assertError(draft(HtlBulkScheduleService.F_ONCE), 'רק foi@htl.org.il');
            System.assert(!HtlBulkScheduleController.getState().canSchedule);
        }
    }

    static void assertError(HtlBulkScheduleController.Draft d, String expected) {
        try {
            HtlBulkScheduleController.save(d);
            System.assert(false, 'expected an error containing ' + expected);
        } catch (AuraHandledException e) {
            System.assert(e.getMessage().contains(expected), e.getMessage());
        }
    }
}
