// מקשר את שלושת המסמכים הקבועים לתבניות הבקשה 01–07 (לא לתזכורת/התראה)
List<Id> docs = new List<Id>{ '069Q500000aKzU5IAK', '069Q500000pEEx2IAG', '069Q500000pEEx3IAG' };
List<ContentDocumentLink> links = new List<ContentDocumentLink>();
for (EmailTemplate t : [SELECT Id FROM EmailTemplate WHERE DeveloperName LIKE 'HTL_FOI_0%' AND (NOT DeveloperName IN ('HTL_FOI_08_Reminder','HTL_FOI_09_PrePetition'))]) {
    Set<Id> have = new Set<Id>();
    for (ContentDocumentLink l : [SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = :t.Id]) have.add(l.ContentDocumentId);
    for (Id d : docs) if (!have.contains(d)) links.add(new ContentDocumentLink(LinkedEntityId = t.Id, ContentDocumentId = d, ShareType = 'V', Visibility = 'AllUsers'));
}
insert links;
System.debug('LINKED ' + links.size());
