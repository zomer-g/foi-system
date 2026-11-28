// בדיקת רינדור: Case זמני בתוך savepoint, רינדור כל 9 התבניות, rollback. לא נשמר ולא נשלח דבר.
Contact ct = [SELECT Id, AccountId FROM Contact WHERE Account.Name = 'משרד התחבורה והבטיחות בדרכים' AND Email != null LIMIT 1];
Savepoint sp = Database.setSavepoint();
Case c = new Case(
    RecordTypeId = Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get('HTL_Request').getRecordTypeId(),
    AccountId = ct.AccountId, ContactId = ct.Id, Origin = 'Request',
    Subject = 'בדיקת תבניות', Subject_R__c = 'בדיקת תבניות', Detail_R__c = 'סמנכ"לים ומשנים למנכ"ל במשרד',
    Description = 'שורה ראשונה של הבקשה.\nשורה שנייה של הבקשה.\n\nפסקה שלישית.',
    HTL_Period__c = 'רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)',
    Request_d__c = Date.newInstance(2026, 7, 1), EB_d__c = Date.newInstance(2026, 7, 28),
    Authority_Ref__c = '12345');
insert c;
for (EmailTemplate t : [SELECT Id, DeveloperName FROM EmailTemplate WHERE DeveloperName LIKE 'HTL_FOI_0%' ORDER BY DeveloperName]) {
    Messaging.SingleEmailMessage m = Messaging.renderStoredEmailTemplate(t.Id, null, c.Id);
    String h = m.getHtmlBody();
    System.debug('RENDER ' + t.DeveloperName + ' || SUBJ=' + m.getSubject() + ' || LEN=' + h.length() + ' || UNMERGED=' + h.contains('{{{') + ' || HEAD=' + h.left(420).replace('\n',' '));
    if (t.DeveloperName.endsWith('Generic') || t.DeveloperName.endsWith('PrePetition')) System.debug('BODY ' + t.DeveloperName + ' || ' + h.replace('\n',' ').left(6000));
}
Database.rollback(sp);
