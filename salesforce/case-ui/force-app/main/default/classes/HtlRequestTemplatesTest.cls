@IsTest
private class HtlRequestTemplatesTest {

    @IsTest(SeeAllData=true)
    static void listsAndRendersTemplates() {
        Account a = new Account(Name = 'רשות בדיקה');
        insert a;
        Contact ct = new Contact(LastName = 'ממונה', AccountId = a.Id, Email = 'foi@example.gov.il');
        insert ct;
        Case parent = new Case(AccountId = a.Id, ContactId = ct.Id, Subject = 'בדיקה', Subject_R__c = 'נושא בדיקה');
        insert parent;
        Case child = new Case(ParentId = parent.Id, Subject = 'RE: בדיקה');
        insert child;

        HtlRequestTemplatesController.Panel before = HtlRequestTemplatesController.panel(parent.Id);
        System.assertEquals(false, before.sent);
        // the test user is an admin, so the Case shows every sender's folder; count from the org, not a fixed number
        Set<String> allFolders = new Set<String>(HtlRequestTemplatesController.FOLDER_BY_OWNER.values());
        Integer all = 0, followUps = 0;
        for (EmailTemplate t : [SELECT DeveloperName FROM EmailTemplate
                                WHERE Folder.DeveloperName IN :allFolders AND IsActive = true]) {
            all++;
            if (t.DeveloperName.endsWith('_Reminder') || t.DeveloperName.endsWith('_PrePetition')) followUps++;
        }
        System.assertEquals(all, before.templates.size(), 'all templates before the request is sent');
        System.assert(!before.templates[0].label.startsWith('01'), 'number prefix is stripped');
        HtlRequestTemplatesController.Panel after = HtlRequestTemplatesController.panel(child.Id);
        System.assertEquals(true, after.sent, 'a linked reply means the request went out');
        System.assertEquals(followUps, after.templates.size(), 'reminder and pre-petition only');

        HtlRequestTemplatesController.Panel waiting = new HtlRequestTemplatesController.Panel();
        System.assert(HtlRequestTemplatesController.applySchedule(
            new Case(Status = HtlRequestTemplatesController.STATUS_SCHEDULED), waiting));
        System.assert(waiting.scheduled && waiting.templates.isEmpty(), 'a scheduled request shows no templates');
        System.assert(!HtlRequestTemplatesController.applySchedule(new Case(Status = 'New'), new HtlRequestTemplatesController.Panel()));

        System.assertEquals(new Set<String>{ 'HTL_FOI_Octopus' }, HtlRequestTemplatesController.folders('zomer@octopus.org.il'));
        System.assertEquals(new Set<String>{ 'HTL_FOI_Requests' }, HtlRequestTemplatesController.folders('FOI@htl.org.il'));
        System.assertEquals(2, HtlRequestTemplatesController.folders('zomerg@gmail.com').size(), 'the admin sees every folder');

        Id generic = [SELECT Id FROM EmailTemplate WHERE DeveloperName = 'HTL_FOI_01_Generic'].Id;
        HtlRequestTemplatesController.Draft d = HtlRequestTemplatesController.render(child.Id, generic);
        System.assert(d.subject.contains('נושא בדיקה'), d.subject);
        System.assertEquals('foi@example.gov.il', d.toAddress);
        System.assert(d.htmlBody.startsWith('<div dir="rtl"'));

        Id diaries = [SELECT Id FROM EmailTemplate WHERE DeveloperName = 'HTL_FOI_02_Diaries'].Id;
        d = HtlRequestTemplatesController.render(parent.Id, diaries);
        System.assert(d.missing.contains('תקופת הבקשה'), String.valueOf(d.missing));

        try {
            HtlRequestTemplatesController.render(parent.Id, a.Id);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assert(true);
        }
    }
}
