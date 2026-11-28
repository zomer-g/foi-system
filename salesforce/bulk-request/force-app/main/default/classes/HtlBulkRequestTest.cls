@IsTest
private class HtlBulkRequestTest {

    @TestSetup
    static void setup() {
        Account withMail = new Account(Name = 'עיריית בדיקה', Type = 'רשות מקומית');
        Account noMail = new Account(Name = 'מועצה בלי ממונה', Type = 'רשות מקומית');
        Account ministry = new Account(Name = 'משרד הבדיקות', Type = 'משרד ממשלתי');
        Account broken = new Account(Name = HtlBulkRequestController.BROKEN_NAME, Type = 'רשות מקומית');
        insert new List<Account>{ withMail, noMail, ministry, broken };
        insert new List<Contact>{
            new Contact(LastName = 'ממונה', FirstName = 'דנה', Email = 'Foi@City.Example.org', AccountId = withMail.Id,
                        Title = 'ממונה על חוק חופש המידע'),
            new Contact(LastName = 'מזכירה', Email = 'office@city.example.org', AccountId = withMail.Id),
            new Contact(LastName = 'לשעבר', Email = 'old@city.example.org', AccountId = withMail.Id,
                        Title = 'ממונה על חוק חופש המידע', FoiCommissioner__c = true),
            new Contact(LastName = 'משרד', Email = 'foi@ministry.example.gov.il', AccountId = ministry.Id)
        };
    }

    static Id acc(String name) {
        return [SELECT Id FROM Account WHERE Name = :name LIMIT 1].Id;
    }

    static User htlUser() {
        return [SELECT Id FROM User WHERE Id = :HtlEmailRouter.htlUserId()];
    }

    static HtlBulkRequestController.Request req(List<Id> ids) {
        HtlBulkRequestController.Request r = new HtlBulkRequestController.Request();
        r.accountIds = ids;
        r.subject = 'הוצאות פרסום 2025';
        r.body = 'שלום {ממונה},\nמבקשים לקבל מ{רשות} את המידע.';
        r.bcc = true;
        return r;
    }

    @IsTest
    static void recipientsPreferCommissionerTitle() {
        Map<Id, HtlBulkRecipients.Recipient> m = HtlBulkRecipients.forAccounts(new Set<Id>{ acc('עיריית בדיקה'), acc('מועצה בלי ממונה'), acc('משרד הבדיקות') });
        System.assertEquals(new List<String>{ 'foi@city.example.org' }, m.get(acc('עיריית בדיקה')).emails);
        System.assertEquals(new List<String>{ 'foi@ministry.example.gov.il' }, m.get(acc('משרד הבדיקות')).emails);
        System.assert(!m.containsKey(acc('מועצה בלי ממונה')));
    }

    @IsTest
    static void contextAndSearch() {
        HtlBulkRequestController.Context ctx = HtlBulkRequestController.getContext();
        Boolean sawLocal = false;
        for (HtlBulkRequestController.Option o : ctx.types) {
            if (o.value == 'רשות מקומית') {
                sawLocal = true;
                System.assert(o.label.contains('(2)'), 'the broken-import account is not counted: ' + o.label);
            }
        }
        System.assert(sawLocal);
        System.assertEquals(HtlBulkRequestController.templates().size(), ctx.templates.size());
        System.assertEquals(ctx.canSend, ctx.fromAddress != null);

        List<HtlBulkRequestController.Authority> local = HtlBulkRequestController.searchAuthorities(new List<String>{ 'רשות מקומית' }, null, false);
        System.assertEquals(2, local.size());
        List<HtlBulkRequestController.Authority> withMail = HtlBulkRequestController.searchAuthorities(new List<String>{ 'רשות מקומית' }, null, true);
        System.assertEquals(1, withMail.size());
        System.assertEquals('foi@city.example.org', withMail[0].emails);

        List<HtlBulkRequestController.Authority> byName = HtlBulkRequestController.searchAuthorities(null, 'משרד', false);
        System.assertEquals(1, byName.size());
        List<HtlBulkRequestController.Authority> blankType = HtlBulkRequestController.searchAuthorities(new List<String>{ HtlBulkRequestController.NO_TYPE, 'משרד ממשלתי' }, null, false);
        System.assertEquals(1, blankType.size());
    }

    @IsTest
    static void getAuthorityById() {
        HtlBulkRequestController.Authority a = HtlBulkRequestController.getAuthority(acc('עיריית בדיקה'));
        System.assertEquals('עיריית בדיקה', a.name);
        System.assertEquals('foi@city.example.org', a.emails);
        System.assertEquals(null, HtlBulkRequestController.getAuthority(UserInfo.getUserId()));
    }

    @IsTest
    static void previewCreatesNothing() {
        HtlBulkRequestController.Preview p = HtlBulkRequestController.preview(req(new List<Id>{ acc('עיריית בדיקה'), acc('מועצה בלי ממונה') }));
        System.assertEquals(2, p.selected);
        System.assertEquals(1, p.recipients.size());
        System.assertEquals(1, p.missing.size());
        System.assertEquals('בקשת חופש מידע - הוצאות פרסום 2025', p.subject);
        System.assert(p.sampleHtml.contains('מעיריית בדיקה'), p.sampleHtml);
        System.assert(p.sampleHtml.contains('דנה ממונה'), p.sampleHtml);
        System.assertEquals(0, [SELECT COUNT() FROM Case]);
        System.assertEquals(0, [SELECT COUNT() FROM HTL_Bulk_Request__c]);
    }

    @IsTest
    static void validation() {
        HtlBulkRequestController.Request r = req(new List<Id>());
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('לא נבחרו')); }
        r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.subject = ' ';
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('נושא')); }
        r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.body = null;
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('נוסח')); }
        r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.testAddress = 'not-an-address';
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('כתובת')); }
    }

    @IsTest
    static void sendOnlyByTheTwoSenders() {
        User other = new User(
            Username = 'bulk-other-' + System.currentTimeMillis() + '@example.com', Email = 'other@example.com',
            LastName = 'אחר', Alias = 'bother', TimeZoneSidKey = 'Asia/Jerusalem', LocaleSidKey = 'iw_IL',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'iw',
            ProfileId = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1].Id);
        insert other;
        System.runAs(other) {
            System.assert(!HtlBulkRequestController.canSend());
            try {
                HtlBulkRequestController.send(req(new List<Id>{ acc('עיריית בדיקה') }));
                System.assert(false);
            } catch (AuraHandledException e) {
                System.assert(e.getMessage().contains('zomer@octopus.org.il'), e.getMessage());
            }
        }
        System.assertEquals(0, [SELECT COUNT() FROM HTL_Bulk_Request__c]);
    }

    @IsTest
    static void sendFromExistingCases() {
        // Cases שנפתחו מראש (תזמון): המייל יוצא מהם, לא נפתחים Cases חדשים
        HTL_Bulk_Request__c draft = new HTL_Bulk_Request__c(Subject__c = 'מתוזמן', Body__c = 'x');
        Case withMail = HtlBulkRequestBatch.newCase(acc('עיריית בדיקה'), null, draft, true);
        Case noMail = HtlBulkRequestBatch.newCase(acc('מועצה בלי ממונה'), null, draft, true);
        for (Case c : new List<Case>{ withMail, noMail }) {
            c.Status = 'Pending';
            c.Request_d__c = null;
            c.Description = 'הנוסח שנשמר ב-Case עבור {רשות}';
        }
        insert new List<Case>{ withMail, noMail };
        ContentVersion v = new ContentVersion(Title = 'אישור תשלום', PathOnClient = 'pay.txt', VersionData = Blob.valueOf('x'));
        insert v;
        insert new ContentDocumentLink(ContentDocumentId = [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :v.Id].ContentDocumentId,
                                       LinkedEntityId = withMail.Id, ShareType = 'V');

        HtlBulkRequestController.Request r = new HtlBulkRequestController.Request();
        r.accountIds = new List<Id>{ acc('עיריית בדיקה'), acc('מועצה בלי ממונה') };
        r.caseIds = new List<Id>{ withMail.Id, noMail.Id };
        r.bcc = false;

        HtlBulkRequestController.Preview p = HtlBulkRequestController.previewOf(r);
        System.assertEquals('בקשת חופש מידע - מתוזמן', p.subject);
        System.assert(p.sampleHtml.contains('הנוסח שנשמר ב-Case עבור עיריית בדיקה'), p.sampleHtml);

        Id bulkId;
        System.runAs(htlUser()) {
            Test.startTest();
            bulkId = HtlBulkRequestController.submit(r);
            Test.stopTest();
        }
        HTL_Bulk_Request__c br = [SELECT Sent_Count__c, Failed_Count__c, Missing_Email_Count__c FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(1, br.Missing_Email_Count__c);
        System.assertEquals(2, [SELECT COUNT() FROM Case], 'no new cases are created');
        Case left = [SELECT Status FROM Case WHERE Id = :noMail.Id];
        System.assertEquals('Pending', left.Status, 'a case without an address is left as it was');
        if (br.Failed_Count__c > 0) return; // בסביבה שבה שליחת מיילים כבויה
        Case done = [SELECT Status, Request_d__c, HTL_Bulk_Request__c FROM Case WHERE Id = :withMail.Id];
        System.assertEquals(HtlEmailRouter.S_SENT, done.Status);
        System.assertEquals(Date.today(), done.Request_d__c);
        System.assertEquals(bulkId, done.HTL_Bulk_Request__c);
    }

    @IsTest
    static void testSendFromExistingCaseLeavesCaseUntouched() {
        HTL_Bulk_Request__c draft = new HTL_Bulk_Request__c(Subject__c = 'מתוזמן', Body__c = 'x');
        Case c = HtlBulkRequestBatch.newCase(acc('עיריית בדיקה'), null, draft, true);
        c.Status = 'Pending';
        c.Request_d__c = null;
        c.Description = 'נוסח';
        insert c;

        HtlBulkRequestController.Request r = new HtlBulkRequestController.Request();
        r.accountIds = new List<Id>{ acc('עיריית בדיקה') };
        r.caseIds = new List<Id>{ c.Id };
        r.testAddress = 'tester@example.com';
        r.bcc = false;
        System.runAs(htlUser()) {
            Test.startTest();
            HtlBulkRequestController.submit(r);
            Test.stopTest();
        }
        Case after = [SELECT Status, Request_d__c, HTL_Bulk_Request__c FROM Case WHERE Id = :c.Id];
        System.assertEquals('Pending', after.Status);
        System.assertEquals(null, after.Request_d__c, 'a test email must not start the deadline');
        System.assertEquals(null, after.HTL_Bulk_Request__c);
        System.assertEquals(0, [SELECT COUNT() FROM EmailMessage WHERE ParentId = :c.Id], 'a test email is not recorded on the case');
    }

    @IsTest
    static void templateFoldersFollowTheSender() {
        System.runAs(htlUser()) {
            System.assertEquals(new List<String>{ HtlBulkRequestController.TEMPLATE_FOLDER }, HtlBulkRequestController.templateFolders());
        }
        List<User> zomer = [SELECT Id FROM User WHERE Username = 'zomer@octopus.org.il' AND IsActive = true];
        List<EmailTemplate> htlTpl = [SELECT Id FROM EmailTemplate WHERE Folder.DeveloperName = :HtlBulkRequestController.TEMPLATE_FOLDER AND IsActive = true LIMIT 1];
        if (zomer.isEmpty()) return;
        System.runAs(zomer[0]) {
            System.assertEquals(new List<String>{ HtlBulkRequestController.OCTOPUS_FOLDER }, HtlBulkRequestController.templateFolders());
            for (EmailTemplate t : HtlBulkRequestController.templates()) {
                System.assertNotEquals(HtlBulkRequestController.TEMPLATE_FOLDER, t.Folder.Name);
            }
            if (htlTpl.isEmpty()) return;
            HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
            r.templateId = htlTpl[0].Id;
            r.period = 'רבעון';
            r.detail = 'מנכ"ל';
            try {
                HtlBulkRequestController.submit(r);
                System.assert(false, 'a הצלחה template must not be sendable by התמנון');
            } catch (HtlBulkRequestController.BulkException e) {
                // התמנון לא רואה בכלל את תיקיית הצלחה (לא נמצאה), ואם היה רואה, התיקייה הייתה נחסמת
                System.assert(e.getMessage().contains('אינה מהתיקייה') || e.getMessage().contains('לא נמצאה'), e.getMessage());
            }
        }
    }

    @IsTest
    static void plainTextKeepsLineBreaks() {
        // הנוסח החופשי: כל שורה נשמרת בחלק הטקסטואלי
        Messaging.SingleEmailMessage m = HtlBulkRequestBatch.compose(null, 'שורה ראשונה\nשורה שנייה\n\nפסקה שלישית', null, 'עיריית בדיקה', 'דנה');
        System.assertEquals('שורה ראשונה\nשורה שנייה\n\nפסקה שלישית', m.getPlainTextBody());

        String html = '<div dir="rtl">\n<p>לכבוד</p>\n<p>דנה ממונה</p>\n<p>פירוט: <a href="https://x.org">המדריך</a> &amp; עוד</p>\n<ul><li>א</li><li>ב</li></ul></div>';
        String plain = HtlBulkRequestBatch.toPlain(html);
        System.assert(plain.startsWith('לכבוד\n\nדנה ממונה\n\n'), plain);
        System.assert(plain.contains('המדריך (https://x.org) & עוד'), plain);
        System.assert(plain.contains('\n• א'), plain);
        System.assert(!plain.contains('\n\n\n'), plain);

        // תבנית אמיתית: יש מעברי שורה בחלק הטקסטואלי
        List<EmailTemplate> generic = [SELECT Id FROM EmailTemplate WHERE DeveloperName = 'HTL_FOI_01_Generic'];
        if (generic.isEmpty()) return;
        HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.templateId = generic[0].Id;
        r.body = 'סעיף א\nסעיף ב';
        Savepoint sp = Database.setSavepoint();
        Case c = HtlBulkRequestBatch.newCase(acc('עיריית בדיקה'), null, new HTL_Bulk_Request__c(Subject__c = 'x', Body__c = r.body), true);
        insert c;
        String text = HtlBulkRequestBatch.compose(generic[0].Id, r.body, c.Id, 'עיריית בדיקה', 'דנה').getPlainTextBody();
        Database.rollback(sp);
        System.assert(text.countMatches('\n') >= 10, 'the template letter keeps its paragraphs: ' + text.left(300));
    }

    @IsTest
    static void ownTemplateKeepsItsSignature() {
        List<User> zomer = [SELECT Id FROM User WHERE Username = 'zomer@octopus.org.il' AND IsActive = true];
        List<EmailTemplate> oct = [SELECT Id, HtmlValue FROM EmailTemplate WHERE DeveloperName = 'HTL_OCT_01_Generic'];
        if (zomer.isEmpty() || oct.isEmpty() || oct[0].HtmlValue == null || !oct[0].HtmlValue.contains('05X-XXXXXXX')) return;
        System.runAs(zomer[0]) {
            HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
            r.templateId = oct[0].Id;
            HtlBulkRequestController.Preview p = HtlBulkRequestController.previewOf(r);
            System.assert(p.sampleHtml.contains('05X-XXXXXXX'), 'the התמנון template keeps its own signature: ' + p.sampleHtml.right(400));
        }
    }

    @IsTest
    static void bccGoesToSenderUnlessHtl() {
        System.runAs(htlUser()) {
            System.assertEquals(HtlBulkRequestBatch.HTL_BCC, HtlBulkRequestBatch.bccAddress());
        }
        List<User> zomer = [SELECT Id, Email FROM User WHERE Username = 'zomer@octopus.org.il' AND IsActive = true];
        if (zomer.isEmpty()) return;
        System.runAs(zomer[0]) {
            System.assertEquals(zomer[0].Email, HtlBulkRequestBatch.bccAddress());
            System.assertEquals(zomer[0].Email, HtlBulkRequestController.getContext().bccAddress);
        }
    }

    @IsTest
    static void submitThrowsPlainExceptionOutsideAura() {
        // תזמון קורא ל-submit מתוך Schedulable, ושם אסור לזרוק AuraHandledException
        try {
            HtlBulkRequestController.submit(req(new List<Id>()));
            System.assert(false);
        } catch (HtlBulkRequestController.BulkException e) {
            System.assert(e.getMessage().contains('לא נבחרו'), e.getMessage());
        }
        try {
            HtlBulkRequestController.previewOf(req(new List<Id>()));
            System.assert(false);
        } catch (HtlBulkRequestController.BulkException e) {
            System.assert(e.getMessage().contains('לא נבחרו'), e.getMessage());
        }
    }

    @IsTest
    static void personalSendIsOwnedBySender() {
        List<User> zomer = [SELECT Id FROM User WHERE Username = 'zomer@octopus.org.il' AND IsActive = true];
        if (zomer.isEmpty()) return;
        Id bulkId;
        System.runAs(zomer[0]) {
            Test.startTest();
            bulkId = HtlBulkRequestController.send(req(new List<Id>{ acc('עיריית בדיקה') }));
            Test.stopTest();
        }
        HTL_Bulk_Request__c br = [SELECT OwnerId, Failed_Count__c FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(zomer[0].Id, br.OwnerId);
        if (br.Failed_Count__c > 0) return; // בסביבה שבה שליחת מיילים כבויה
        Case c = [SELECT OwnerId, RecordType.DeveloperName, HTL_Email_Type__c, Request_d__c FROM Case WHERE HTL_Bulk_Request__c = :bulkId];
        System.assertEquals(zomer[0].Id, c.OwnerId);
        System.assertEquals('requestRT', c.RecordType.DeveloperName);
        System.assertEquals(null, c.HTL_Email_Type__c);
        System.assertEquals(Date.today(), c.Request_d__c);
    }

    @IsTest
    static void sendCreatesCasesForAuthoritiesWithAddress() {
        Id bulkId;
        System.runAs(htlUser()) {
            // the sender uploads the file, as in the form: a file another user owns can't be shared on by the sender
            ContentVersion v = new ContentVersion(Title = 'נספח', PathOnClient = 'nispach.txt', VersionData = Blob.valueOf('x'));
            insert v;
            Id docId = [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :v.Id].ContentDocumentId;
            HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה'), acc('מועצה בלי ממונה'), acc('משרד הבדיקות') });
            r.contentDocumentIds = new List<Id>{ docId };
            r.period = ' 2025 ';
            Test.startTest();
            bulkId = HtlBulkRequestController.send(r);
            Test.stopTest();
        }

        HTL_Bulk_Request__c br = [SELECT Status__c, Sent_Count__c, Missing_Email_Count__c, Missing_Email__c, Failed_Count__c, Selected_Count__c
                                  FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(3, br.Selected_Count__c);
        System.assertEquals(1, br.Missing_Email_Count__c);
        System.assertEquals('מועצה בלי ממונה', br.Missing_Email__c);
        System.assertEquals(br.Sent_Count__c + br.Failed_Count__c, 2);
        System.assertEquals(1, [SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId = :bulkId]);

        if (br.Failed_Count__c > 0) return; // בסביבה שבה שליחת מיילים כבויה
        System.assertEquals('נשלחה', br.Status__c);
        List<Case> cases = [SELECT OwnerId, RecordTypeId, Status, HTL_Email_Type__c, Request_d__c, Subject, Origin, Account.Name,
                                   Contact.Email, Subject_R__c, Description, HTL_Period__c
                            FROM Case WHERE HTL_Bulk_Request__c = :bulkId ORDER BY Account.Name];
        System.assertEquals(2, cases.size());
        for (Case c : cases) {
            System.assertEquals(HtlEmailRouter.htlUserId(), c.OwnerId);
            System.assertEquals(HtlEmailRouter.htlRecordTypeId(), c.RecordTypeId);
            System.assertEquals('נשלחה', c.Status);
            System.assertEquals('בקשה', c.HTL_Email_Type__c);
            System.assertEquals(Date.today(), c.Request_d__c);
            System.assertEquals('בקשת חופש מידע - הוצאות פרסום 2025', c.Subject);
            System.assertEquals('הוצאות פרסום 2025', c.Subject_R__c);
            System.assertEquals('2025', c.HTL_Period__c);
            System.assert(c.Description.contains('מבקשים לקבל'));
            System.assertNotEquals(null, c.Contact.Email, 'the case is linked to the commissioner contact');
        }
    }

    @IsTest
    static void testSendGoesToOneAddressOnly() {
        Id bulkId;
        System.runAs(htlUser()) {
            HtlBulkRequestController.Request r = req(new List<Id>{ acc('מועצה בלי ממונה'), acc('עיריית בדיקה') });
            r.testAddress = 'tester@example.com';
            r.bcc = false;
            Test.startTest();
            bulkId = HtlBulkRequestController.send(r);
            Test.stopTest();
        }
        HTL_Bulk_Request__c br = [SELECT Selected_Count__c, Sent_Count__c, Failed_Count__c, Missing_Email_Count__c, Test_Address__c
                                  FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(1, br.Selected_Count__c);
        System.assertEquals(0, br.Missing_Email_Count__c, 'a test send ignores the missing commissioner address');
        System.assertEquals(1, br.Sent_Count__c + br.Failed_Count__c);
        System.assertEquals('tester@example.com', br.Test_Address__c);
    }

    @IsTest
    static void orgTemplateMergesCommissionerAndBody() {
        List<EmailTemplate> generic = [SELECT Id FROM EmailTemplate WHERE DeveloperName = 'HTL_FOI_01_Generic'];
        if (generic.isEmpty()) return; // התבניות של הצלחה לא קיימות בסביבה הזו
        HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.templateId = generic[0].Id;
        r.body = 'רשימת הוצאות הפרסום';
        HtlBulkRequestController.Preview p = HtlBulkRequestController.preview(r);
        System.assert(p.sampleHtml.contains('דנה ממונה'), p.sampleHtml);
        System.assert(p.sampleHtml.contains('עיריית בדיקה'), p.sampleHtml);
        System.assert(p.sampleHtml.contains('רשימת הוצאות הפרסום'), p.sampleHtml);
        System.assert(!p.sampleHtml.contains('{{{'), p.sampleHtml);
        System.assertEquals(0, [SELECT COUNT() FROM Case]);
    }

    @IsTest
    static void templateFieldsAreRequiredAndMerged() {
        EmailTemplate t = new EmailTemplate(
            Name = 'תקופתית', DeveloperName = 'Htl_Bulk_Period_Tpl', TemplateType = 'custom', FolderId = UserInfo.getUserId(),
            Subject = 'x', HtmlValue = '<p>יומנים לתקופה: {!Case.HTL_Period__c}, תפקידים: {!Case.Detail_R__c}</p>', IsActive = true);
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert t;
        }
        HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.templateId = t.Id;
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('תקופת הבקשה'), e.getMessage()); }
        r.period = 'רבעון שלישי 2026';
        try { HtlBulkRequestController.preview(r); System.assert(false); } catch (AuraHandledException e) { System.assert(e.getMessage().contains('בעלי התפקידים'), e.getMessage()); }
        r.detail = 'המנכ"ל';
        HtlBulkRequestController.Preview p = HtlBulkRequestController.preview(r);
        System.assert(p.sampleHtml.contains('רבעון שלישי 2026'), p.sampleHtml);
        System.assertEquals(0, [SELECT COUNT() FROM Case]);
    }

    @IsTest
    static void existingRequestTemplatesAreNotOffered() {
        for (EmailTemplate t : HtlBulkRequestController.templates()) {
            System.assert(!(t.HtmlValue + t.Body).contains('Authority_Ref__c'), t.Name);
        }
    }

    @IsTest
    static void personalSenderSignsTemplateAsThemself() {
        String html = '<div><p>יש להשיב לכתובת foi@htl.org.il בלבד.</p><p>בטלפון 05Y-YYYYYYY.</p>'
            + '<p>בברכה,</p><p>עו"ד אלעד מן, יועמ"ש הצלחה</p><p>הצלחה | foi@htl.org.il | 05Y-YYYYYYY</p></div>';
        String out = HtlBulkRequestBatch.resign(html);
        System.assert(!out.contains('אלעד מן'), out);
        System.assert(!out.contains('05Y-YYYYYYY'), out);
        System.assert(out.contains(UserInfo.getUserEmail().escapeHtml4() + ' בלבד'), out);
        System.assert(out.endsWith('</div>'), out);
    }

    @IsTest
    static void composeWithTemplate() {
        EmailTemplate t = new EmailTemplate(
            Name = 'בדיקה', DeveloperName = 'Htl_Bulk_Test_Tpl', TemplateType = 'custom', FolderId = UserInfo.getUserId(),
            Subject = 'x', HtmlValue = '<p>לכבוד {ממונה}, {רשות}</p><p>{טקסט_הבקשה}</p>', IsActive = true);
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert t;
        }
        HtlBulkRequestController.Request r = req(new List<Id>{ acc('עיריית בדיקה') });
        r.templateId = t.Id;
        r.body = 'שורה א\nשורה ב';
        HtlBulkRequestController.Preview p = HtlBulkRequestController.preview(r);
        System.assert(p.sampleHtml.contains('לכבוד דנה ממונה, עיריית בדיקה'), p.sampleHtml);
        System.assert(p.sampleHtml.contains('שורה א<br/>שורה ב'), p.sampleHtml);
        System.assertEquals(0, [SELECT COUNT() FROM Case]);
    }
}