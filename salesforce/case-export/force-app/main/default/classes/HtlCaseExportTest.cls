@IsTest
private class HtlCaseExportTest {

    @TestSetup
    static void setup() {
        Account a = new Account(Name = 'משרד הבדיקות');
        insert a;
        Contact c = new Contact(LastName = 'ממונה', AccountId = a.Id, Email = 'foi@test.gov.il');
        insert c;
        Case req = new Case(Subject = 'בקשת חופש מידע - בדיקה', AccountId = a.Id, ContactId = c.Id,
                            Request_d__c = Date.newInstance(2026, 1, 15), Authority_Ref__c = 'REF-1');
        insert req;
        Case reply = new Case(Subject = 'אישור קבלה', ParentId = req.Id);
        insert reply;

        List<EmailMessage> ems = new List<EmailMessage>{
            new EmailMessage(ParentId = req.Id, Incoming = false, FromAddress = 'foi@htl.org.il', FromName = 'הצלחה',
                ToAddress = 'foi@test.gov.il', BccAddress = 'foi@htl.org.il', Subject = 'בקשת חופש מידע',
                TextBody = '# שורה\r\n- רשימה\n\n\n\nסוף <x>', MessageDate = Datetime.newInstanceGmt(2026, 1, 15, 8, 0, 0)),
            new EmailMessage(ParentId = reply.Id, Incoming = true, FromAddress = 'foi@test.gov.il',
                ToAddress = 'foi@htl.org.il', CcAddress = 'cc@test.gov.il', Subject = 'RE: בקשת חופש מידע',
                HtmlBody = '<html><head><style>p{}</style></head><body><p>התקבלה&nbsp;בקשתך</p>שורה<br/>שנייה &amp; עוד</body></html>',
                MessageDate = Datetime.newInstanceGmt(2026, 1, 16, 9, 30, 0))
        };
        insert ems;
        insert new Attachment(ParentId = ems[1].Id, Name = 'אישור.pdf', Body = Blob.valueOf('x'));
        insert new ContentVersion(Title = 'החלטה', PathOnClient = 'החלטה.pdf', VersionData = Blob.valueOf('y'),
                                  FirstPublishLocationId = ems[1].Id);
    }

    static Case request() { return [SELECT Id FROM Case WHERE ParentId = null LIMIT 1]; }
    static Case child() { return [SELECT Id FROM Case WHERE ParentId != null LIMIT 1]; }

    @IsTest
    static void buildsFromChildAndOrdersChronologically() {
        Test.startTest();
        HtlCaseExportService.Bundle ex = HtlCaseExportService.build(child().Id);
        Test.stopTest();

        System.assertEquals(request().Id, ex.header.caseId, 'a child exports its parent request');
        System.assertEquals('משרד הבדיקות', ex.header.authority);
        System.assertEquals('ממונה <foi@test.gov.il>', ex.header.commissioner);
        System.assertEquals('15/01/2026', ex.header.requestDate);
        System.assertEquals(1, ex.header.childCount);
        System.assertEquals(2, ex.messages.size());

        HtlCaseExportService.Msg out = ex.messages[0];
        System.assertEquals('יוצא', out.direction);
        System.assertEquals('הצלחה <foi@htl.org.il>', out.fromText);
        System.assertEquals('15/01/2026 10:00', out.dateText, 'Israel time');
        System.assert(!out.body.contains('\r') && !out.body.contains('\n\n\n'), out.body);
        System.assertEquals(null, out.docType);

        HtlCaseExportService.Msg inc = ex.messages[1];
        System.assertEquals('נכנס', inc.direction);
        System.assertEquals('foi@test.gov.il', inc.fromText);
        System.assert(inc.body.contains('התקבלה בקשתך'), inc.body);
        System.assert(inc.body.contains('שורה\nשנייה & עוד'), inc.body);
        System.assert(!inc.body.contains('p{}'), 'style removed');
        System.assertEquals(2, inc.attachments.size());
        System.assert(inc.attachmentsText.contains('אישור.pdf') && inc.attachmentsText.contains('החלטה.pdf'), inc.attachmentsText);
    }

    @IsTest
    static void markdownContainsHeaderAndEscapedBodies() {
        String md = HtlCaseExportService.toMarkdown(HtlCaseExportService.build(request().Id));
        System.assert(md.startsWith('# תיעוד התכתבות - בקשה'), md);
        System.assert(md.contains('**מספר פנייה ברשות:** REF-1'), md);
        System.assert(md.contains('**קבצים מצורפים:**'), md);
        System.assert(md.contains('> \\# שורה'), 'leading # escaped: ' + md);
        System.assert(md.contains('> \\- רשימה'), 'leading - escaped: ' + md);
        System.assert(md.contains('סוף &lt;x&gt;'), md);
        System.assert(md.contains('**העתק מוסתר:**'), md);
    }

    @IsTest
    static void controllerAuraMethods() {
        Id childId = child().Id;
        HtlCaseExportController.Info info = HtlCaseExportController.getInfo(childId);
        System.assertEquals(request().Id, info.rootId);
        System.assert(info.isChild);
        System.assertEquals(2, info.messageCount);
        System.assertEquals(1, info.childCount);

        Map<String, String> res = HtlCaseExportController.getMarkdown(childId);
        System.assert(res.get('fileName').endsWith('.md'));
        System.assert(res.get('content').contains('RE: בקשת חופש מידע'));

        Id docId = HtlCaseExportController.saveMarkdown(childId);
        System.assertEquals(1, [SELECT COUNT() FROM ContentDocumentLink WHERE ContentDocumentId = :docId AND LinkedEntityId = :info.rootId]);
    }

    @IsTest
    static void auraErrorsAreHandled() {
        try {
            HtlCaseExportController.getInfo(UserInfo.getUserId());
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assertNotEquals(null, e.getMessage());
        }
        try {
            HtlCaseExportController.getMarkdown(UserInfo.getUserId());
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assertNotEquals(null, e.getMessage());
        }
        try {
            HtlCaseExportController.saveMarkdown(UserInfo.getUserId());
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assertNotEquals(null, e.getMessage());
        }
    }

    @IsTest
    static void printPage() {
        PageReference p = Page.HtlCaseExportPrint;
        p.getParameters().put('id', child().Id);
        Test.setCurrentPage(p);
        HtlCaseExportController ctl = new HtlCaseExportController();
        System.assertEquals(null, ctl.error);
        System.assertEquals(2, ctl.messages.size());
        System.assertEquals(request().Id, ctl.header.caseId);

        Test.setCurrentPage(Page.HtlCaseExportPrint);
        ctl = new HtlCaseExportController();
        System.assertNotEquals(null, ctl.error, 'missing id shows an error');
    }

    @IsTest
    static void htmlHelpers() {
        System.assertEquals('', HtlCaseExportService.htmlToText(null));
        System.assertEquals('א\nב', HtlCaseExportService.htmlToText('א<br>ב'));
    }
}
