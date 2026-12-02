@IsTest
private class HtlWorkspaceApiTest {

    static Id requestRt() {
        return Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get('requestRT').getRecordTypeId();
    }

    @TestSetup
    static void setup() {
        insert new Case(Subject = 'בקשה לבדיקה', RecordTypeId = requestRt(), Status = 'New', Origin = 'Request');
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert new EmailTemplate(Name = 'Workspace test', DeveloperName = 'HTL_Workspace_Test_Tpl', TemplateType = 'text',
                FolderId = UserInfo.getUserId(), IsActive = true, Subject = 'נושא {!Case.Subject}', Body = 'גוף {!Case.Subject}');
        }
    }

    static Case req() {
        return [SELECT Id FROM Case WHERE Subject = 'בקשה לבדיקה' LIMIT 1];
    }

    static Map<String, Object> call(Map<String, Object> body) {
        RestContext.request = new RestRequest();
        RestContext.request.requestBody = Blob.valueOf(JSON.serialize(body));
        RestContext.response = new RestResponse();
        HtlWorkspaceApi.doPost();
        Map<String, Object> out = (Map<String, Object>) JSON.deserializeUntyped(RestContext.response.responseBody.toString());
        out.put('_status', RestContext.response.statusCode);
        return out;
    }

    @IsTest
    static void emailTypesListAndSet() {
        Id caseId = req().Id;
        EmailMessage m = new EmailMessage(ParentId = caseId, Subject = 'עדכון', FromAddress = 'foi@example.gov.il', ToAddress = 'a@example.org',
            Incoming = true, MessageDate = Datetime.now(), Status = '0', TextBody = 'פנייתך התקבלה והועברה לטיפול.');
        insert m;
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'emailTypes', 'caseId' => caseId });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.areEqual(1, ((List<Object>) out.get('emails')).size());
        out = call(new Map<String, Object>{ 'action' => 'emailType', 'caseId' => caseId, 'emailId' => m.Id, 'type' => 'החלטה או מענה' });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.areEqual('החלטה או מענה', [SELECT HTL_Email_Type_Manual__c FROM EmailMessage WHERE Id = :m.Id].HTL_Email_Type_Manual__c);
        out = call(new Map<String, Object>{ 'action' => 'emailType', 'caseId' => caseId, 'emailId' => m.Id, 'type' => 'לא סוג' });
        Assert.areEqual(400, out.get('_status'));
    }

    @IsTest
    static void panelListsSender() {
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'panel', 'caseId' => req().Id });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.isNotNull(out.get('sender'));
        Assert.isNotNull(out.get('panel'));
    }

    @IsTest
    static void renderMergesTheCase() {
        Id tpl = [SELECT Id FROM EmailTemplate WHERE DeveloperName = 'HTL_Workspace_Test_Tpl'].Id;
        insert new ContentDocumentLink(LinkedEntityId = tpl, ShareType = 'V',
            ContentDocumentId = [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :file(null)].ContentDocumentId);
        HtlWorkspaceApi.Rendered r = HtlWorkspaceApi.render(req().Id, tpl);
        Assert.areEqual('נושא בקשה לבדיקה', r.subject);
        Assert.isTrue(r.html.contains('בקשה לבדיקה'));
        Assert.areEqual(1, r.files.size());
    }

    static Id file(Id caseId) {
        ContentVersion v = new ContentVersion(Title = 'מסמך', PathOnClient = 'doc.txt', VersionData = Blob.valueOf('x'));
        if (caseId != null) v.FirstPublishLocationId = caseId;
        insert v;
        return v.Id;
    }

    @IsTest
    static void sendLogsOnTheRequestAndKeepsStatus() {
        Case c = req();
        Id v = file(c.Id);
        Test.startTest();
        HtlWorkspaceApi.Sent s = HtlWorkspaceApi.send(c.Id, new List<String>{ ' Someone@Example.com ' }, new List<String>(),
            'נושא', '<p>שלום</p>', new List<String>{ v }, true, true);
        Test.stopTest();
        Assert.areEqual(c.Id, s.caseId);
        Assert.areEqual('someone@example.com', s.to[0]);
        Assert.areNotEqual('Pending', [SELECT Status FROM Case WHERE Id = :c.Id].Status);
    }

    @IsTest
    static void sendRefusesOutsideSendersAndBadInput() {
        Case c = req();
        // the admin running the tests is a sender, so check the refusal as another user
        User other = new User(Username = 'ws-other-' + System.currentTimeMillis() + '@example.com', Email = 'other@example.com',
            LastName = 'אחר', Alias = 'wsother', TimeZoneSidKey = 'Asia/Jerusalem', LocaleSidKey = 'iw_IL',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'iw',
            ProfileId = [SELECT Id FROM Profile WHERE Name = 'System Administrator' LIMIT 1].Id);
        insert other;
        System.runAs(other) {
            Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'send', 'caseId' => c.Id,
                'to' => new List<String>{ 'a@example.com' }, 'subject' => 's', 'html' => 'h' });
            Assert.areEqual(400, out.get('_status'));
            Assert.isTrue(String.valueOf(out.get('error')).contains('השליחה מותרת'), String.valueOf(out));
        }

        for (List<Object> bad : new List<List<Object>>{
                new List<Object>{ new List<String>(), 's', 'h' },
                new List<Object>{ new List<String>{ 'not-an-address' }, 's', 'h' },
                new List<Object>{ new List<String>{ 'a@example.com' }, '', 'h' },
                new List<Object>{ new List<String>{ 'a@example.com' }, 's', '{{{Case.Subject}}}' } }) {
            try {
                HtlWorkspaceApi.send(c.Id, (List<String>) bad[0], new List<String>(), (String) bad[1], (String) bad[2],
                                     new List<String>(), false, true);
                Assert.fail('expected an error for ' + bad);
            } catch (HtlWorkspaceApi.ApiException e) {
                Assert.isNotNull(e.getMessage());
            }
        }
    }

    @IsTest
    static void linkChecksAndUnknownAction() {
        Case c = req();
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'link', 'caseId' => c.Id, 'requestId' => c.Id });
        Assert.areEqual(400, out.get('_status'));
        Assert.areEqual('אי אפשר לשייך תיק לעצמו.', out.get('error'));
        out = call(new Map<String, Object>{ 'action' => 'nope', 'caseId' => c.Id });
        Assert.areEqual(400, out.get('_status'));
        out = call(new Map<String, Object>{ 'action' => 'panel' });
        Assert.areEqual(400, out.get('_status'));
        out = call(new Map<String, Object>{ 'action' => 'linkFind', 'caseId' => c.Id, 'term' => 'בדיקה' });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        out = call(new Map<String, Object>{ 'action' => 'linkContext', 'caseId' => c.Id });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
    }

    @IsTest
    static void exportAndOdata() {
        Case c = req();
        insert new EmailMessage(ParentId = c.Id, Incoming = true, Subject = 'מענה', TextBody = 'גוף המענה',
            FromAddress = 'a@example.gov.il', ToAddress = 'b@example.org', MessageDate = Datetime.now());
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'export', 'caseId' => c.Id });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.isTrue(((String) out.get('markdown')).contains('גוף המענה'), String.valueOf(out));
        Assert.isTrue(((String) out.get('fileName')).endsWith('.md'));
        Assert.areEqual(1, ((List<Object>) out.get('messages')).size());
        out = call(new Map<String, Object>{ 'action' => 'odataLoad', 'caseId' => c.Id });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        // nothing chosen: refused, with HtlOdataSend's own message
        out = call(new Map<String, Object>{ 'action' => 'odataPrepare', 'caseId' => c.Id, 'subject' => 'x', 'versionIds' => new List<String>() });
        Assert.areEqual(400, out.get('_status'));
        Assert.areNotEqual('הפעולה נכשלה ב-Salesforce.', out.get('error'));
    }

    @IsTest
    static void newRequestContextAndAuthorities() {
        Account a = new Account(Name = 'רשות לבדיקה', Type = 'משרד ממשלתי');
        insert a;
        insert new Contact(LastName = 'ממונה', Title = 'ממונה על חופש המידע', Email = 'foi@example.gov.il', AccountId = a.Id);
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'newContext' });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.isNotNull(out.get('context'));
        out = call(new Map<String, Object>{ 'action' => 'authorities', 'term' => 'רשות לבדיקה', 'types' => new List<String>{ 'משרד ממשלתי' } });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.areEqual(1, ((List<Object>) out.get('authorities')).size());
        out = call(new Map<String, Object>{ 'action' => 'authority', 'accountId' => a.Id });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));

        Map<String, Object> req = new Map<String, Object>{ 'accountIds' => new List<Id>{ a.Id }, 'subject' => 'נתונים', 'body' => 'נא לשלוח' };
        out = call(new Map<String, Object>{ 'action' => 'bulkPreview', 'req' => req });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.areEqual(1, ((List<Object>) out.get('recipients')).size());
        // a bad request comes back with the controller's own message
        out = call(new Map<String, Object>{ 'action' => 'bulkPreview', 'req' => new Map<String, Object>{ 'accountIds' => new List<Id>() } });
        Assert.areEqual('לא נבחרו רשויות.', out.get('error'));
        out = call(new Map<String, Object>{ 'action' => 'bulkSend' });
        Assert.areEqual('חסרים פרטי הבקשה.', out.get('error'));
    }

    @IsTest
    static void outreachPreviewAndChecks() {
        Account a = new Account(Name = 'רשות לפנייה', Type = 'משרד ממשלתי');
        insert a;
        insert new Contact(LastName = 'פניות ציבור', Email = 'service@outreach.example.gov.il', AccountId = a.Id, HTL_Contact_Role__c = 'פניות ציבור');
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'contactRoles' });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.isTrue(((List<Object>) out.get('roles')).contains('פניות ציבור'));
        Map<String, Object> req = new Map<String, Object>{ 'accountIds' => new List<Id>{ a.Id }, 'subject' => 'בקשה לפגישה',
            'body' => 'נשמח לפגישה', 'recipientRole' => 'פניות ציבור' };
        out = call(new Map<String, Object>{ 'action' => 'outreachPreview', 'req' => req });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.areEqual(1, ((List<Object>) out.get('recipients')).size());
        Assert.areEqual('בקשה לפגישה', out.get('subject'));
        out = call(new Map<String, Object>{ 'action' => 'outreachPreview', 'req' => new Map<String, Object>{ 'accountIds' => new List<Id>() } });
        Assert.areEqual('לא נבחרו רשויות.', out.get('error'));
        out = call(new Map<String, Object>{ 'action' => 'outreachSend' });
        Assert.areEqual('חסרים פרטי הפנייה.', out.get('error'));
    }

    @IsTest
    static void schedulesStateAndChecks() {
        Map<String, Object> out = call(new Map<String, Object>{ 'action' => 'schedules' });
        Assert.areEqual(200, out.get('_status'), String.valueOf(out));
        Assert.isNotNull(out.get('schedules'));
        for (String action : new List<String>{ 'schedule', 'schedulePause', 'scheduleDryRun', 'scheduleRunNow' }) {
            out = call(new Map<String, Object>{ 'action' => action });
            Assert.areEqual('חסר scheduleId.', out.get('error'), action);
        }
        out = call(new Map<String, Object>{ 'action' => 'scheduleSave' });
        Assert.areEqual('חסרים פרטי התזמון.', out.get('error'));
        // a draft without a name is refused by the controller, and its message gets through
        out = call(new Map<String, Object>{ 'action' => 'scheduleSave', 'draft' => new Map<String, Object>{ 'frequency' => 'חד פעמי' } });
        Assert.areEqual(400, out.get('_status'));
        Assert.areNotEqual('הפעולה נכשלה ב-Salesforce.', out.get('error'), String.valueOf(out));
        Id missing = Id.valueOf(Schema.SObjectType.HTL_Bulk_Schedule__c.getKeyPrefix() + '000000000001');
        out = call(new Map<String, Object>{ 'action' => 'schedule', 'scheduleId' => missing });
        Assert.areEqual(400, out.get('_status'));
    }

    @IsTest
    static void cleanDedupesAndLowercases() {
        Assert.areEqual(new List<String>{ 'a@b.co' }, HtlWorkspaceApi.clean(new List<String>{ 'A@b.co', ' a@b.co', '' }));
    }
}
