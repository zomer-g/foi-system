@IsTest
private class HtlFoiClaudeActionTest {

    @TestSetup
    static void setup() {
        Account a = new Account(Name = 'עיריית בדיקה לקלוד', Type = 'רשות מקומית');
        Account empty = new Account(Name = 'מועצה בלי ממונה', Type = 'רשות מקומית');
        insert new List<Account>{ a, empty };
        insert new Contact(LastName = 'ממונה', FirstName = 'דנה', Email = 'foi@city.example.org', AccountId = a.Id,
                           Title = 'ממונה על חוק חופש המידע');
    }

    static Account acc(String name) {
        return [SELECT Id FROM Account WHERE Name = :name LIMIT 1];
    }

    static User htlUser() {
        return [SELECT Id FROM User WHERE Id = :HtlEmailRouter.htlUserId()];
    }

    static HtlFoiClaudeAction.Output run(HtlFoiClaudeAction.Input i) {
        return HtlFoiClaudeAction.run(new List<HtlFoiClaudeAction.Input>{ i })[0];
    }

    static HtlFoiClaudeAction.Input newRequest(String action) {
        HtlFoiClaudeAction.Input i = new HtlFoiClaudeAction.Input();
        i.action = action;
        i.accountId = acc('עיריית בדיקה לקלוד').Id;
        i.template = '1';
        i.subject = 'הוצאות פרסום 2025';
        i.body = 'נבקש את פירוט הוצאות הפרסום לשנת 2025.';
        return i;
    }

    @IsTest
    static void listsTemplates() {
        HtlFoiClaudeAction.Input i = new HtlFoiClaudeAction.Input();
        i.action = 'templates';
        HtlFoiClaudeAction.Output o = run(i);
        System.assert(o.ok, o.message);
        List<Object> rows = (List<Object>) JSON.deserializeUntyped(o.data);
        List<String> folders = HtlBulkRequestController.templateFolders();
        System.assertEquals([SELECT COUNT() FROM EmailTemplate WHERE IsActive = true AND Folder.DeveloperName IN :folders], rows.size());
        System.assert(rows.size() > 0);
    }

    @IsTest
    static void previewThenSend() {
        System.runAs(htlUser()) {
            HtlFoiClaudeAction.Output p = run(newRequest('preview'));
            System.assert(p.ok, p.message);
            System.assert(p.text.contains('הוצאות הפרסום לשנת 2025'), p.text);
            System.assertEquals('foi@city.example.org', p.toAddresses);
            System.assert(p.subject.startsWith('בקשת חופש מידע - '), p.subject);
            System.assertEquals(0, [SELECT COUNT() FROM Case], 'preview saves nothing');

            HtlFoiClaudeAction.Input noToken = newRequest('send');
            System.assert(!run(noToken).ok, 'send without the preview token is blocked');

            HtlFoiClaudeAction.Input changed = newRequest('send');
            changed.body = 'נוסח אחר';
            changed.token = p.token;
            System.assert(!run(changed).ok, 'a token from different content is rejected');

            HtlFoiClaudeAction.Input s = newRequest('send');
            s.token = p.token;
            Test.startTest();
            HtlFoiClaudeAction.Output sent = run(s);
            Test.stopTest();
            System.assert(sent.ok, sent.message);
            Case c = [SELECT Status, RecordType.DeveloperName, ContactId, Subject_R__c, Description FROM Case];
            System.assertEquals('HTL_Request', c.RecordType.DeveloperName);
            System.assertEquals(HtlEmailRouter.S_SENT, c.Status);
            System.assertNotEquals(null, c.ContactId);
            System.assertEquals('הוצאות פרסום 2025', c.Subject_R__c);

            HtlFoiClaudeAction.Input st = new HtlFoiClaudeAction.Input();
            st.action = 'status';
            st.bulkRequestId = sent.bulkRequestId;
            HtlFoiClaudeAction.Output so = run(st);
            System.assert(so.ok, so.message);
            System.assertNotEquals(null, so.caseNumber);
        }
    }

    @IsTest
    static void defaultSubjectFromTemplate() {
        HtlFoiClaudeAction.Input i = newRequest('preview');
        i.template = '02';
        i.subject = null;
        i.body = null;
        i.period = 'רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)';
        HtlFoiClaudeAction.Output o = run(i);
        System.assert(o.ok, o.message);
        System.assert(o.subject.contains('יומני שרים') && o.subject.contains('רבעון שלישי 2026'), o.subject);
    }

    @IsTest
    static void rejectsBadInput() {
        HtlFoiClaudeAction.Input i = new HtlFoiClaudeAction.Input();
        i.action = 'delete';
        System.assert(!run(i).ok);

        HtlFoiClaudeAction.Input followupAsNew = newRequest('preview');
        followupAsNew.template = '08';
        System.assert(!run(followupAsNew).ok);

        HtlFoiClaudeAction.Input noMail = newRequest('preview');
        noMail.accountId = acc('מועצה בלי ממונה').Id;
        HtlFoiClaudeAction.Output o = run(noMail);
        System.assert(o.ok, o.message);
        System.assert(o.message.contains('אין כתובת ממונה'), o.message);
        noMail.action = 'send';
        noMail.token = o.token;
        System.assert(!run(noMail).ok);

        HtlFoiClaudeAction.Input missingCase = new HtlFoiClaudeAction.Input();
        missingCase.action = 'status';
        missingCase.caseRef = '99999999';
        System.assert(!run(missingCase).ok);
    }

    @IsTest
    static void reminderFromOriginalCase() {
        System.runAs(htlUser()) {
            Account a = acc('עיריית בדיקה לקלוד');
            Contact ct = [SELECT Id FROM Contact WHERE AccountId = :a.Id];
            Case c = new Case(AccountId = a.Id, ContactId = ct.Id, Subject = 'בקשת חופש מידע - הוצאות פרסום',
                              Subject_R__c = 'הוצאות פרסום', Request_d__c = Date.today().addDays(-40),
                              Authority_Ref__c = '2026-123', RecordTypeId = HtlEmailRouter.htlRecordTypeId(),
                              OwnerId = HtlEmailRouter.htlUserId(), Status = HtlEmailRouter.S_SENT);
            insert c;
            String caseNo = [SELECT CaseNumber FROM Case WHERE Id = :c.Id].CaseNumber;

            HtlFoiClaudeAction.Input p = new HtlFoiClaudeAction.Input();
            p.action = 'followup_preview';
            p.caseRef = caseNo;
            p.template = '08';
            HtlFoiClaudeAction.Output po = run(p);
            System.assert(po.ok, po.message);
            System.assert(po.subject.startsWith('תזכורת'), po.subject);
            System.assert(po.text.contains('2026-123'), po.text);

            HtlFoiClaudeAction.Input s = new HtlFoiClaudeAction.Input();
            s.action = 'followup_send';
            s.caseRef = caseNo;
            s.template = '08';
            s.token = po.token;
            HtlFoiClaudeAction.Output so = run(s);
            System.assert(so.ok, so.message);
            System.assertEquals(1, [SELECT COUNT() FROM EmailMessage WHERE RelatedToId = :c.Id OR ParentId = :c.Id]);
            System.assertNotEquals('Pending', [SELECT Status FROM Case WHERE Id = :c.Id].Status);

            HtlFoiClaudeAction.Input st = new HtlFoiClaudeAction.Input();
            st.action = 'status';
            st.caseRef = c.Id;
            HtlFoiClaudeAction.Output sto = run(st);
            System.assert(sto.ok, sto.message);
            System.assert(sto.data.contains('"emails"'), sto.data);
        }
    }

    @IsTest
    static void eachSenderGetsOwnFolder() {
        User oct = [SELECT Id FROM User WHERE Username = 'zomer@octopus.org.il'];
        System.runAs(oct) {
            System.assertEquals(new List<String>{ 'HTL_FOI_Octopus' }, HtlFoiClaudeAction.folders());
            HtlFoiClaudeAction.Input i = newRequest('preview');
            i.template = 'HTL_FOI_02_Diaries';
            i.period = 'שנת 2026';
            HtlFoiClaudeAction.Output o = run(i);
            System.assert(!o.ok, 'the octopus sender cannot use הצלחה templates');
        }
        System.runAs(htlUser()) {
            System.assertEquals(new List<String>{ HtlBulkRequestController.TEMPLATE_FOLDER }, HtlFoiClaudeAction.folders());
        }
    }

    @IsTest
    static void tokenDependsOnContent() {
        System.assertNotEquals(HtlFoiClaudeAction.token(new List<String>{ 'a' }), HtlFoiClaudeAction.token(new List<String>{ 'b' }));
    }
}
