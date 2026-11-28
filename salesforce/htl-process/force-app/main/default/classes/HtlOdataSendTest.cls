@IsTest
private class HtlOdataSendTest {

    static Id fileOn(Id entity, String title, String ext) {
        ContentVersion v = new ContentVersion(Title = title, PathOnClient = title + '.' + ext,
            VersionData = Blob.valueOf('x'), FirstPublishLocationId = entity);
        insert v;
        return v.Id;
    }

    static HtlOdataSend.FileRow row(HtlOdataSend.Context ctx, Id versionId) {
        for (HtlOdataSend.FileRow f : ctx.files) if (f.versionId == versionId) return f;
        return null;
    }

    @IsTest
    static void sendsRequestTitleAndFilesFromTheCaseAndItsReplies() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Inbox__c = 'odata.org.il+test@gmail.com');
        HtlEmailRouter.disabled = true;
        Account gov = new Account(Name = 'משרד האוצר');
        insert gov;
        Case req = new Case(Subject = 'בקשת חופש מידע - שכר בכירים', Origin = 'Request', AccountId = gov.Id);
        insert req;
        EmailMessage ours = new EmailMessage(ParentId = req.Id, Subject = 'בקשת חופש מידע', FromAddress = 'foi@htl.org.il',
            ToAddress = 'a@mof.gov.il', Incoming = false, MessageDate = Datetime.now().addDays(-30), Status = '3');
        insert ours;
        Case reply = new Case(Subject = 'FW: החלטה', ParentId = req.Id, Origin = 'Email');
        insert reply;
        EmailMessage e = new EmailMessage(ParentId = reply.Id, Subject = 'Re: החלטה', FromAddress = 'a@mof.gov.il',
            ToAddress = 'foi@htl.org.il', Incoming = true, MessageDate = Datetime.now(), Status = '0', TextBody = 'מצורפת ההחלטה');
        insert e;
        HtlEmailRouter.disabled = false;
        Id poa = fileOn(ours.Id, 'ייפוי כח', 'pdf');
        Id pdf = fileOn(e.Id, 'החלטה 2015-26-0512', 'pdf');
        Id logo = fileOn(e.Id, 'image001', 'png');
        Id manual = fileOn(req.Id, 'מסמך שהועלה ידנית', 'pdf');

        // מהבקשה: כל הקבצים, וקובץ ששלחנו לרשות לא מסומן מראש
        HtlOdataSend.Context ctx = HtlOdataSend.load(req.Id);
        System.assertEquals('odata.org.il+test@gmail.com', ctx.toAddress);
        System.assertEquals('משרד האוצר - שכר בכירים', ctx.subject);
        System.assertEquals(4, ctx.files.size());
        System.assert(row(ctx, pdf).preselected);
        System.assert(row(ctx, manual).preselected);
        System.assert(!row(ctx, logo).preselected);
        System.assert(!row(ctx, poa).preselected);

        // מהמענה: כותרת הבקשה
        System.assertEquals('משרד האוצר - שכר בכירים', HtlOdataSend.load(reply.Id).subject);

        Test.startTest();
        Datetime sent = HtlOdataSend.send(req.Id, new List<Id>{ pdf, manual }, ctx.subject, null);
        Test.stopTest();
        System.assertNotEquals(null, sent);
        System.assertNotEquals(null, [SELECT HTL_Odata_Sent__c FROM Case WHERE Id = :req.Id].HTL_Odata_Sent__c);
        EmailMessage out = [SELECT Id, Subject FROM EmailMessage WHERE ParentId = :req.Id AND Incoming = false
                            AND ToAddress = 'odata.org.il+test@gmail.com'];
        System.assertEquals('משרד האוצר - שכר בכירים', out.Subject);
        System.assertEquals(2, [SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId = :out.Id]);

        try {
            HtlOdataSend.send(reply.Id, new List<Id>{ fileOn(null, 'אחר', 'pdf') }, 'x', null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException ex) {
            System.assert(ex.getMessage().contains('קובץ'));
        }
    }

    @IsTest
    static void needsTheUserAddressAndStripsPrefixes() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Inbox__c = null);
        Case c = new Case(Subject = 'Fwd: RE: מענה לבקשה', Origin = 'Email');
        insert c;
        HtlOdataSend.Context ctx = HtlOdataSend.load(c.Id);
        System.assertEquals(null, ctx.toAddress);
        System.assertEquals('מענה לבקשה', ctx.subject);
        System.assertEquals(2, ctx.warnings.size());
        System.assert(ctx.messages.isEmpty());
        System.assertEquals(null, ctx.messageId);
        try {
            HtlOdataSend.send(c.Id, null, 'x', null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException ex) {
            System.assert(ex.getMessage().contains('ODATA-MAIL'));
        }
    }

    @IsTest
    static void attachesTheLastMessageAsPdfWhenTheAnswerIsInTheBody() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Inbox__c = 'odata.org.il+test@gmail.com', HTL_Odata_Org__c = 'hatzlacha');
        HtlEmailRouter.disabled = true;
        Case req = new Case(Subject = 'נהלים', Origin = 'Request');
        insert req;
        Case reply = new Case(Subject = 'מענה', ParentId = req.Id, Origin = 'Email');
        insert reply;
        EmailMessage e = new EmailMessage(ParentId = reply.Id, Subject = 'מענה לבקשתך', FromAddress = 'a@gov.il',
            ToAddress = 'foi@htl.org.il', Incoming = true, MessageDate = Datetime.now(), Status = '0',
            TextBody = 'שלום רב, המידע המבוקש: 12 נהלים (ראו סעיף 3).');
        insert e;
        HtlEmailRouter.disabled = false;
        fileOn(e.Id, 'image001', 'png');

        HtlOdataSend.Context ctx = HtlOdataSend.load(req.Id);
        System.assertEquals('hatzlacha', ctx.org);
        System.assert(ctx.suggestMessagePdf, 'רק תמונת חתימה, ולכן מציעים PDF');
        System.assertEquals(e.Id, ctx.messageId);
        System.assert(ctx.messages[0].label.contains('מענה לבקשתך'));

        HtlOdataSend.send(req.Id, new List<Id>(), ctx.subject, ctx.messageId);
        EmailMessage out = [SELECT Id FROM EmailMessage WHERE ParentId = :req.Id AND Incoming = false];
        List<ContentDocumentLink> sent = [SELECT ContentDocument.Title FROM ContentDocumentLink WHERE LinkedEntityId = :out.Id];
        System.assertEquals(1, sent.size());
        System.assert(sent[0].ContentDocument.Title.startsWith('מענה בגוף המייל'));
        System.assertEquals(1, [SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId = :req.Id
                                AND ContentDocument.Title LIKE 'מענה בגוף המייל%'], 'ה-PDF נשמר גם בתיק');

        Test.setCurrentPage(Page.HtlOdataMessagePdf);
        ApexPages.currentPage().getParameters().put('id', e.Id);
        HtlOdataMessagePdf page = new HtlOdataMessagePdf();
        System.assertEquals('a@gov.il', page.sender.substringBetween('<', '>'));
        System.assert(!page.lines.isEmpty());
    }

    @IsTest
    static void pdfTextIsInVisualOrder() {
        System.assertEquals('ברו םולש', HtlOdataMessagePdf.visual('שלום ורב'));
        // מספרים וכתובות נשארים בסדרם, סוגריים מתהפכים
        System.assertEquals('2026 ןושאר ןועבר (12-34)', HtlOdataMessagePdf.visual('(12-34) רבעון ראשון 2026'));
        System.assertEquals('From: a@b.il', HtlOdataMessagePdf.visual('From: a@b.il'));
        List<String> lines = HtlOdataMessagePdf.wrap('אחת שתיים שלוש\n' + 'x'.repeat(25), 10);
        System.assertEquals(new List<String>{ 'אחת שתיים', 'שלוש', 'xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx' }, lines);
        System.assertEquals('', HtlOdataMessagePdf.textOf(new EmailMessage()));
        System.assertEquals('א\nב', HtlOdataMessagePdf.textOf(new EmailMessage(HtmlBody = '<p>א</p><p>ב</p>')));
    }

    class ServiceMock implements HttpCalloutMock {
        Integer status;
        String body;
        String received;
        ServiceMock(Integer status, String body) { this.status = status; this.body = body; }
        public HttpResponse respond(HttpRequest req) {
            received = req.getBody();
            System.assertEquals(HtlOdataSend.UPLOAD_URL, req.getEndpoint());
            HttpResponse r = new HttpResponse();
            r.setStatusCode(status);
            r.setBody(body);
            return r;
        }
    }

    @IsTest
    static void uploadsThroughTheServiceAndKeepsTheDataset() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Org__c = 'hatzlacha');
        HtlEmailRouter.disabled = true;
        Case req = new Case(Subject = 'נהלים', Origin = 'Request');
        insert req;
        Case reply = new Case(Subject = 'מענה', ParentId = req.Id, Origin = 'Email');
        insert reply;
        HtlEmailRouter.disabled = false;
        Id pdf = fileOn(reply.Id, 'החלטה', 'pdf');

        String nonce = HtlOdataSend.prepareUpload(reply.Id, new List<Id>{ pdf }, 'משרד - נהלים', null, true, 'יומני פגישות לשנת 2026');
        System.assertEquals(32, nonce.length());
        Map<String, Object> job = (Map<String, Object>) JSON.deserializeUntyped(
            [SELECT HTL_Odata_Job__c FROM Case WHERE Id = :reply.Id].HTL_Odata_Job__c);
        System.assertEquals(nonce, job.get('nonce'));
        System.assertEquals('משרד - נהלים', job.get('subject'));
        System.assertEquals(1, ((List<Object>) job.get('versionIds')).size());
        System.assertEquals(true, job.get('isPublic'));
        System.assertEquals('יומני פגישות לשנת 2026', job.get('notes'));

        ServiceMock mock = new ServiceMock(200, '{"ok":true,"created":true,"datasetId":"ds-1","private":true,'
            + '"datasetUrl":"https://www.odata.org.il/dataset/x","resources":[{"id":"r1","name":"החלטה.pdf"}]}');
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        HtlOdataSend.UploadResult r = HtlOdataSend.upload(reply.Id, nonce);
        Test.stopTest();
        System.assert(mock.received.contains(nonce));
        System.assertEquals(1, r.files);
        System.assert(r.created && r.isPrivate);
        Case saved = [SELECT HTL_Odata_Dataset__c, odata_link__c FROM Case WHERE Id = :req.Id];
        System.assertEquals('ds-1', saved.HTL_Odata_Dataset__c, 'נשמר בבקשה');
        System.assertEquals('https://www.odata.org.il/dataset/x', saved.odata_link__c, 'הקישור לכפתור נשמר בבקשה');
        System.assertEquals(null, [SELECT odata_link__c FROM Case WHERE Id = :reply.Id].odata_link__c);
        Case after = [SELECT HTL_Odata_Job__c, HTL_Odata_Sent__c FROM Case WHERE Id = :reply.Id];
        System.assertEquals(null, after.HTL_Odata_Job__c);
        System.assertNotEquals(null, after.HTL_Odata_Sent__c);
        System.assertEquals('ds-1', HtlOdataSend.load(reply.Id).datasetId);
        FeedItem post = [SELECT Body, LinkUrl FROM FeedItem WHERE ParentId = :reply.Id];
        System.assertEquals('https://www.odata.org.il/dataset/x', post.LinkUrl);
        System.assert(post.Body.contains('החלטה.pdf'), post.Body);
    }

    @IsTest
    static void keepsAManualLinkToAnotherSite() {
        String url = 'https://www.odata.org.il/dataset/ds-1';
        System.assert(HtlOdataSend.linkChanges(null, url));
        System.assert(HtlOdataSend.linkChanges('https://www.odata.org.il/dataset/old', url), 'קישור ישן למידע לעם מתעדכן');
        System.assert(!HtlOdataSend.linkChanges(url, url));
        System.assert(!HtlOdataSend.linkChanges('https://bit.ly/courtReg', url), 'קישור ידני לאתר אחר נשאר');
        System.assert(!HtlOdataSend.linkChanges(null, null));
        System.assert(!HtlOdataSend.linkChanges(null, 'javascript:alert(1)'));
    }

    @IsTest
    static void keepsAPartlyCreatedDatasetWhenTheUploadFails() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Org__c = null);
        Case c = new Case(Subject = 'נהלים', Origin = 'Request');
        insert c;
        Id pdf = fileOn(c.Id, 'החלטה', 'pdf');
        try {
            HtlOdataSend.prepareUpload(c.Id, new List<Id>{ pdf }, 'x', null, false, null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException ex) {
            System.assert(ex.getMessage().contains('ODATA-ORG'));
        }
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Org__c = 'hatzlacha');
        String nonce = HtlOdataSend.prepareUpload(c.Id, new List<Id>{ pdf }, 'x', null, false, null);
        Test.setMock(HttpCalloutMock.class, new ServiceMock(502, '{"ok":false,"error":"resource_create failed","datasetId":"ds-2"}'));
        Test.startTest();
        HtlOdataSend.UploadResult r = HtlOdataSend.upload(c.Id, nonce);
        Test.stopTest();
        System.assert(r.error.contains('resource_create'));
        System.assertEquals('ds-2', [SELECT HTL_Odata_Dataset__c FROM Case WHERE Id = :c.Id].HTL_Odata_Dataset__c, 'ניסיון חוזר יוסיף לאותו דאטהסט');
    }

    @IsTest
    static void attachesAnOutgoingMessageWhenThereIsNoReply() {
        update new User(Id = UserInfo.getUserId(), HTL_Odata_Inbox__c = 'odata.org.il+test@gmail.com');
        HtlEmailRouter.disabled = true;
        Case c = new Case(Subject = 'יומני שרים', Origin = 'Request');
        insert c;
        EmailMessage out = new EmailMessage(ParentId = c.Id, Subject = 'בקשת חופש מידע - יומני שרים', FromAddress = 'zomer@octopus.org.il',
            ToAddress = 'foi@gov.il', Incoming = false, MessageDate = Datetime.now(), Status = '3', TextBody = 'שלום רב');
        insert out;
        Case other = new Case(Subject = 'אחר', Origin = 'Request');
        insert other;
        EmailMessage foreign = new EmailMessage(ParentId = other.Id, Subject = 'אחר', FromAddress = 'a@b.il',
            ToAddress = 'c@d.il', Incoming = true, MessageDate = Datetime.now(), Status = '0', TextBody = 'x');
        insert foreign;
        HtlEmailRouter.disabled = false;

        HtlOdataSend.Context ctx = HtlOdataSend.load(c.Id);
        System.assertEquals(out.Id, ctx.messageId, 'אין הודעה מהרשות, ולכן מוצעת היוצאת');
        System.assert(!ctx.suggestMessagePdf);
        System.assert(ctx.messages[0].label.startsWith('יוצא'));

        HtlOdataSend.send(c.Id, new List<Id>(), ctx.subject, out.Id);
        System.assertEquals(1, [SELECT COUNT() FROM ContentVersion WHERE Title LIKE 'גוף המייל היוצא%']);
        try {
            HtlOdataSend.send(c.Id, new List<Id>(), ctx.subject, foreign.Id);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException ex) {
            System.assert(ex.getMessage().contains('לא שייכת'));
        }
    }
}
