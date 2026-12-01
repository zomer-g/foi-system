@IsTest
private class HtlOutreachTest {

    @TestSetup
    static void setup() {
        Account ministry = new Account(Name = 'משרד הבדיקות', Type = 'משרד ממשלתי');
        Account city = new Account(Name = 'עיריית בדיקה', Type = 'רשות מקומית');
        insert new List<Account>{ ministry, city };
        insert new List<Contact>{
            new Contact(LastName = 'ממונה', Email = 'foi@ministry.example.gov.il', AccountId = ministry.Id, Title = 'ממונה על חוק חופש המידע'),
            new Contact(LastName = 'פניות ציבור', Email = 'Service@Ministry.example.gov.il', AccountId = ministry.Id, HTL_Contact_Role__c = 'פניות ציבור'),
            new Contact(LastName = 'לשעבר', Email = 'old@ministry.example.gov.il', AccountId = ministry.Id, FoiCommissioner__c = true),
            new Contact(LastName = 'ממונה קודם', Email = 'former@ministry.example.gov.il', AccountId = ministry.Id,
                        Title = 'ממונה על חוק חופש המידע', HTL_Contact_Role__c = 'ממונה לשעבר'),
            new Contact(LastName = 'ממונה', Email = 'foi@city.example.org', AccountId = city.Id)
        };
    }

    static Id acc(String name) {
        return [SELECT Id FROM Account WHERE Name = :name LIMIT 1].Id;
    }

    static HtlOutreach.Request req(List<Id> ids, String role) {
        HtlOutreach.Request r = new HtlOutreach.Request();
        r.accountIds = ids;
        r.subject = 'בקשה לפגישה';
        r.body = 'שלום,\nנשמח לפגישה עם {רשות}.';
        r.recipientRole = role;
        return r;
    }

    @IsTest
    static void roleMarksContactAsNotCommissioner() {
        Contact c = [SELECT FoiCommissioner__c FROM Contact WHERE Email = 'service@ministry.example.gov.il'];
        System.assert(c.FoiCommissioner__c, 'a public-inquiries contact is never an FOI recipient');
        Contact foi = [SELECT Id, FoiCommissioner__c FROM Contact WHERE Email = 'foi@ministry.example.gov.il'];
        System.assert(!foi.FoiCommissioner__c);
        foi.HTL_Contact_Role__c = HtlContactRoles.COMMISSIONER;
        update foi;
        System.assert(![SELECT FoiCommissioner__c FROM Contact WHERE Id = :foi.Id].FoiCommissioner__c);
        // בקשת מידע ממשיכה ללכת רק לממונה
        System.assertEquals(new List<String>{ 'foi@ministry.example.gov.il' },
            HtlBulkRecipients.forAccounts(new Set<Id>{ acc('משרד הבדיקות') }).get(acc('משרד הבדיקות')).emails);
    }

    @IsTest
    static void recipientsByRole() {
        Set<Id> ids = new Set<Id>{ acc('משרד הבדיקות'), acc('עיריית בדיקה') };
        Map<Id, HtlBulkRecipients.Recipient> pub = HtlContactRoles.forAccounts(ids, 'פניות ציבור');
        System.assertEquals(new List<String>{ 'service@ministry.example.gov.il' }, pub.get(acc('משרד הבדיקות')).emails);
        System.assert(!pub.containsKey(acc('עיריית בדיקה')));
        Map<Id, HtlBulkRecipients.Recipient> com = HtlContactRoles.forAccounts(ids, HtlContactRoles.COMMISSIONER);
        System.assertEquals(new List<String>{ 'foi@ministry.example.gov.il' }, com.get(acc('משרד הבדיקות')).emails);
        System.assertEquals(new List<String>{ 'foi@city.example.org' }, com.get(acc('עיריית בדיקה')).emails);
        Map<Id, HtlBulkRecipients.Recipient> everyone = HtlContactRoles.forAccounts(ids, HtlContactRoles.ALL);
        System.assertEquals(2, everyone.get(acc('משרד הבדיקות')).emails.size(), 'not the former commissioner');
        System.assert(!HtlContactRoles.forAccounts(ids, HtlContactRoles.FORMER).containsKey(acc('משרד הבדיקות')), 'a former commissioner is never a recipient');
        System.assert([SELECT FoiCommissioner__c FROM Contact WHERE Email = 'former@ministry.example.gov.il'].FoiCommissioner__c);
    }

    @IsTest
    static void validation() {
        assertError(req(new List<Id>(), null), 'לא נבחרו רשויות');
        HtlOutreach.Request r = req(new List<Id>{ acc('משרד הבדיקות') }, 'תפקיד שלא קיים');
        assertError(r, 'תפקיד נמענים לא מוכר');
        r = req(new List<Id>{ acc('משרד הבדיקות') }, null);
        r.body = ' ';
        assertError(r, 'חסר נוסח');
        r = req(new List<Id>{ acc('משרד הבדיקות') }, null);
        r.subject = null;
        assertError(r, 'חסר נושא');
        r = req(new List<Id>{ acc('משרד הבדיקות') }, null);
        r.testAddress = 'not-an-address';
        assertError(r, 'כתובת הניסיון');
    }

    static void assertError(HtlOutreach.Request r, String text) {
        try {
            HtlOutreach.preview(r);
            System.assert(false, 'expected: ' + text);
        } catch (HtlBulkRequestController.BulkException e) {
            System.assert(e.getMessage().contains(text), e.getMessage());
        }
    }

    @IsTest
    static void previewSavesNothing() {
        HtlBulkRequestController.Preview p = HtlOutreach.preview(req(new List<Id>{ acc('משרד הבדיקות'), acc('עיריית בדיקה') }, 'פניות ציבור'));
        System.assertEquals(2, p.selected);
        System.assertEquals('בקשה לפגישה', p.subject, 'no FOI prefix');
        System.assertEquals(1, p.recipients.size());
        System.assertEquals('service@ministry.example.gov.il', p.recipients[0].emails);
        System.assertEquals(1, p.missing.size());
        System.assert(p.sampleHtml.contains('משרד הבדיקות'), p.sampleHtml);
        System.assertEquals(0, [SELECT COUNT() FROM Case]);
        System.assertEquals(0, [SELECT COUNT() FROM HTL_Bulk_Request__c]);
    }

    @IsTest
    static void sendOpensGeneralCaseTheRouterLeavesAlone() {
        User htl = [SELECT Id FROM User WHERE Id = :HtlEmailRouter.htlUserId()];
        Id bulkId;
        System.runAs(htl) {
            Test.startTest();
            bulkId = HtlOutreach.submit(req(new List<Id>{ acc('משרד הבדיקות'), acc('עיריית בדיקה') }, 'פניות ציבור'));
            Test.stopTest();
        }
        HTL_Bulk_Request__c br = [SELECT Kind__c, Recipient_Role__c, Selected_Count__c, Sent_Count__c, Failed_Count__c,
                                         Missing_Email_Count__c, Missing_Email__c, Status__c
                                  FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(HtlOutreach.KIND, br.Kind__c);
        System.assertEquals('פניות ציבור', br.Recipient_Role__c);
        System.assertEquals(2, br.Selected_Count__c);
        System.assertEquals(1, br.Missing_Email_Count__c);
        System.assertEquals('עיריית בדיקה', br.Missing_Email__c);
        if (br.Failed_Count__c > 0) return; // בסביבה שבה שליחת מיילים כבויה
        System.assertEquals('נשלחה', br.Status__c);
        Case c = [SELECT OwnerId, RecordType.DeveloperName, Status, HTL_Email_Type__c, Subject, ParentId, Request_d__c,
                         Contact.Email, Description
                  FROM Case WHERE HTL_Bulk_Request__c = :bulkId];
        System.assertEquals('generalRT', c.RecordType.DeveloperName, 'not turned into an FOI request');
        System.assertEquals(HtlOutreach.T_OUTREACH, c.HTL_Email_Type__c);
        System.assertEquals('בקשה לפגישה', c.Subject);
        System.assertEquals('New', c.Status);
        System.assertEquals(null, c.ParentId);
        System.assertEquals(null, c.Request_d__c, 'no request date: not an FOI request');
        System.assertEquals(HtlEmailRouter.htlUserId(), c.OwnerId);
        System.assertEquals('service@ministry.example.gov.il', c.Contact.Email);
    }

    @IsTest
    static void testSendGoesToOneAddressOnly() {
        User htl = [SELECT Id FROM User WHERE Id = :HtlEmailRouter.htlUserId()];
        Id bulkId;
        System.runAs(htl) {
            HtlOutreach.Request r = req(new List<Id>{ acc('עיריית בדיקה'), acc('משרד הבדיקות') }, HtlContactRoles.ALL);
            r.testAddress = 'me@example.org';
            r.bcc = true;
            ContentVersion v = new ContentVersion(Title = 'מכתב', PathOnClient = 'michtav.txt', VersionData = Blob.valueOf('x'));
            insert v;
            r.contentDocumentIds = new List<Id>{ [SELECT ContentDocumentId FROM ContentVersion WHERE Id = :v.Id].ContentDocumentId };
            Test.startTest();
            bulkId = HtlOutreach.submit(r);
            Test.stopTest();
        }
        HTL_Bulk_Request__c br = [SELECT Selected_Count__c, Test_Address__c, Bcc_Self__c FROM HTL_Bulk_Request__c WHERE Id = :bulkId];
        System.assertEquals(1, br.Selected_Count__c);
        System.assertEquals('me@example.org', br.Test_Address__c);
        System.assert(br.Bcc_Self__c);
        System.assertEquals(1, [SELECT COUNT() FROM ContentDocumentLink WHERE LinkedEntityId = :bulkId]);
    }

    @IsTest
    static void onlySendersSend() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];
        User u = new User(Alias = 'outr', Email = 'outreach-test@example.org', EmailEncodingKey = 'UTF-8', LastName = 'בדיקה',
                          LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US', ProfileId = p.Id, TimeZoneSidKey = 'Asia/Jerusalem',
                          UserName = 'outreach-test-' + Crypto.getRandomInteger() + '@example.org');
        insert u;
        HtlOutreach.Request r = req(new List<Id>{ acc('משרד הבדיקות') }, null);
        System.runAs(u) {
            try {
                HtlOutreach.submit(r);
                System.assert(false, 'not a sender');
            } catch (HtlBulkRequestController.BulkException e) {
                System.assert(e.getMessage().contains('שליחה מותרת רק'), e.getMessage());
            }
        }
    }
}
