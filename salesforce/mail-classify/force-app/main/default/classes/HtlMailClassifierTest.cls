@IsTest
private class HtlMailClassifierTest {

    static EmailMessage mail(String fromAddr, String subject, String body, String headers) {
        return new EmailMessage(FromAddress = fromAddr, Subject = subject, TextBody = body, Headers = headers);
    }

    static String cls(String fromAddr, String subject, String body, String headers) {
        return HtlMailClassifier.classify(mail(fromAddr, subject, body, headers), false);
    }

    // הכללים שבארגון (HTL_Mail_Rule__mdt) על דוגמאות אמיתיות מתיבת הדואר של התמנון
    @IsTest
    static void deployedRulesSortRealExamples() {
        System.assertEquals(HtlMailClassifier.C_NOTICE, cls('DecisionsPublishing@court.gov.il', 'עדכון אודות שינוי רמת החסיון של תיק',
            'נבקש לעדכנכם כי בתיקים הבאים ניתנה החלטה על חיסיון:', null));
        System.assertEquals(HtlMailClassifier.C_NOTICE, cls('clerk@court.gov.il', 'עדכון',
            'בתיק ת"פ 53558-08-26 ניתנה החלטה על איסור פרסום כל פרט מזהה', null));
        // אותו נוסח מאדם פרטי אינו הודעת חיסיון
        System.assertEquals(HtlMailClassifier.C_INQUIRY, cls('person1@gmail.com', null,
            'אני שולח לך החלטה. ניתנה החלטה על איסור פרסום שמי', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('noreply-apps-scripts-notifications@google.com',
            'Summary of failures for Google Apps Script: Datagov versions 1', 'x', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('wordpress@octopus.org.il', '[octopus.org.il] Site Lockout Notification', 'x', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('odata.org.il+donotreply@gmail.com', 'Your dataset was created successfully', 'x', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('notsalmon@substack.com', 'New thread', 'x', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('office@thehearth.co.uk', 'Winter Art Fair',
            'x', 'Received: x\nList-Unsubscribe: <mailto:u@x>\nSubject: y'));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('sales@kaizin-agency.com', 'היכרות', 'x', null));
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('rashut-hataagidim@justice.gov.il', 'הרשמה לקורס בנושא AI!', 'x', null));
        // פניות של אנשים
        System.assertEquals(HtlMailClassifier.C_INQUIRY, cls('person2@gmail.com',
            'בקשה להסרת אינדקס ותיקים תחת השם מעין אברהמי מאתר תולעת המשפט', 'שלום רב', null));
        System.assertEquals(HtlMailClassifier.C_INQUIRY, cls('person3@gmail.com', 'נתוני הקורונה',
            'נתונים שהתקבלו לפי חוק חופש המידע', null), 'אדם פרטי שמזכיר חופש מידע אינו מענה של רשות');
        // מענה של רשות
        System.assertEquals(HtlMailClassifier.C_FOI, cls('foi@mot.gov.il', 'מענה לפנייתך',
            'בהמשך לבקשתך לפי חוק חופש המידע', null));
        // ממונה מוכר (איש קשר של רשות) בלי מילות מפתח: בקשת מידע; אותו מייל משולח לא מוכר: פנייה
        System.assertEquals(HtlMailClassifier.C_FOI, HtlMailClassifier.classify(mail('foi@haifaport.co.il', 'אישור', 'x', null), true));
        System.assertEquals(HtlMailClassifier.C_INQUIRY, HtlMailClassifier.classify(mail('foi@haifaport.co.il', 'אישור', 'x', null), false));
        // עורך הדין של הצלחה הוא איש קשר, אבל העברה ממנו לתמנון היא פנייה
        System.assertEquals(HtlMailClassifier.C_INQUIRY, HtlMailClassifier.classify(mail('lawyer@man-barak.com', 'FW: בקשה לטיפול', 'x', null), true));
        // הכתובת של התמנון עצמה (עותק של מייל שנשלח): לא מסווגים
        System.assertEquals(null, cls('zomer@octopus.org.il', 'תזמון "רשות המסים": נשלחה', 'x', null));
        // נפילה לכללי הרעש הקבועים של המנתב
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('alerts@example.com', 'Security alert for x', 'x', null));
    }

    @IsTest
    static void rulesCanBeReplaced() {
        HtlMailClassifier.cachedRules = new List<HtlMailClassifier.Rule>{
            new HtlMailClassifier.Rule(HtlMailClassifier.C_SPAM, 'Subject_Or_Body', 'קנו עכשיו', null)
        };
        System.assertEquals(HtlMailClassifier.C_SPAM, cls('a@b.com', 'שלום', 'קנו עכשיו!', null));
        System.assertEquals(HtlMailClassifier.C_INQUIRY, cls('a@b.com', 'שלום', 'שאלה', null));
    }

    @IsTest
    static void routerClassifiesNewOctopusCases() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        Account auth = new Account(Name = 'רשות בדיקה');
        insert auth;
        insert new List<Contact>{
            new Contact(LastName = 'ממונה', Email = 'memune@authority-test.co.il', AccountId = auth.Id, Title = 'ממונה על חוק חופש המידע'),
            // איש קשר ישן שאינו ממונה (כמו visualping או אדם פרטי): לא הופך מייל לבקשת מידע
            new Contact(LastName = 'סתם', Email = 'someone@authority-test.co.il', AccountId = auth.Id)
        };
        HtlMailClassifier.preloadCommissioners(new Set<String>{ 'MEMUNE@authority-test.co.il', 'someone@authority-test.co.il' });
        System.assert(HtlMailClassifier.isCommissioner('memune@authority-test.co.il'));
        System.assert(!HtlMailClassifier.isCommissioner('someone@authority-test.co.il'));

        Map<String, Case> cs = new Map<String, Case>();
        for (String k : new List<String>{ 'notice', 'spam', 'inquiry', 'foi', 'own' }) {
            cs.put(k, new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = k));
        }
        insert cs.values();
        List<EmailMessage> ms = new List<EmailMessage>{
            new EmailMessage(ParentId = cs.get('notice').Id, Incoming = true, Status = '0', FromAddress = 'decisionspublishing@court.gov.il',
                Subject = 'עדכון אודות שינוי רמת החסיון של תיק', TextBody = 'x', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = cs.get('spam').Id, Incoming = true, Status = '0', FromAddress = 'no-reply@amazonaws.com',
                Subject = 'Action required', TextBody = 'x', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = cs.get('inquiry').Id, Incoming = true, Status = '0', FromAddress = 'person@gmail.com',
                Subject = 'שאלה על מאגר עסקאות הנדל"ן', TextBody = 'שלום גיא', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = cs.get('foi').Id, Incoming = true, Status = '0', FromAddress = 'memune@authority-test.co.il',
                Subject = 'אישור קבלה', TextBody = 'x', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = cs.get('own').Id, Incoming = true, Status = '0', FromAddress = 'zomer@octopus.org.il',
                Subject = 'תזמון: נשלחה', TextBody = 'x', MessageDate = Datetime.now())
        };
        Test.startTest();
        insert ms;
        Test.stopTest();

        Map<Id, Case> got = new Map<Id, Case>([SELECT Id, Status, IsClosed, close_reason__c, HTL_Mail_Category__c, Origin,
                                                      RecordType.DeveloperName, HTL_Deadline_Status__c FROM Case WHERE Id IN :cs.values()]);
        Case n = got.get(cs.get('notice').Id);
        System.assertEquals(HtlMailClassifier.C_NOTICE, n.HTL_Mail_Category__c, 'errors=' + HtlEmailRouter.errors);
        System.assertEquals('TollatRT', n.RecordType.DeveloperName);
        System.assert(n.IsClosed);
        System.assertEquals(HtlMailClassifier.R_NOTICE, n.close_reason__c);

        Case s = got.get(cs.get('spam').Id);
        System.assertEquals(HtlMailClassifier.C_SPAM, s.HTL_Mail_Category__c);
        System.assertEquals('generalRT', s.RecordType.DeveloperName);
        System.assert(s.IsClosed);
        System.assertEquals(HtlMailClassifier.R_SPAM, s.close_reason__c);

        Case i = got.get(cs.get('inquiry').Id);
        System.assertEquals(HtlMailClassifier.C_INQUIRY, i.HTL_Mail_Category__c);
        System.assertEquals('generalRT', i.RecordType.DeveloperName);
        System.assertEquals('Inquiries', i.Origin);
        System.assert(!i.IsClosed);
        System.assertEquals(null, i.HTL_Deadline_Status__c, 'פנייה אינה בקשת מידע ואין לה מצב מועד');

        Case f = got.get(cs.get('foi').Id);
        System.assertEquals(HtlMailClassifier.C_FOI, f.HTL_Mail_Category__c);
        System.assertEquals('requestRT', f.RecordType.DeveloperName);
        System.assert(!f.IsClosed);

        Case o = got.get(cs.get('own').Id);
        System.assertEquals(null, o.HTL_Mail_Category__c);
        System.assertEquals('requestRT', o.RecordType.DeveloperName);
    }

    // מה שחוזר לתיבה אחרי שליחה מתוזמנת (4.11, תיקים 37968/37969): עותק BCC של הבקשה והודעת התזמון.
    // אף אחד מהם אינו בקשת מידע חדשה.
    @IsTest
    static void scheduledSendMailIsNeverANewRequest() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        HTL_Bulk_Request__c br = new HTL_Bulk_Request__c(Subject__c = 'בקשת חופש מידע - בדיקה', Body__c = 'x');
        insert br;
        HtlEmailRouter.disabled = true;
        Case req = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = HtlEmailRouter.S_SENT,
                            Subject = 'בקשת חופש מידע - בדיקה', Request_d__c = Date.today(), HTL_Bulk_Request__c = br.Id);
        insert req;
        insert new EmailMessage(ParentId = req.Id, Incoming = false, Status = '3', FromAddress = 'zomer@octopus.org.il',
            ToAddress = 'hofesh@taxes.mof.gov.il', Subject = req.Subject, TextBody = 'x', MessageDate = Datetime.now(),
            MessageIdentifier = '<sent-copy-test@sfdc.net>');
        HtlEmailRouter.disabled = false;

        Map<String, Case> cs = new Map<String, Case>();
        for (String k : new List<String>{ 'copy', 'result', 'action' }) {
            cs.put(k, new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = k));
        }
        insert cs.values();
        Test.startTest();
        insert new List<EmailMessage>{
            new EmailMessage(ParentId = cs.get('copy').Id, Incoming = true, Status = '0', FromAddress = 'zomer@octopus.org.il',
                ToAddress = 'hofesh@taxes.mof.gov.il', Subject = req.Subject, TextBody = 'לכבוד הממונה', MessageDate = Datetime.now(),
                MessageIdentifier = '<sent-copy-test@sfdc.net>'),
            new EmailMessage(ParentId = cs.get('result').Id, Incoming = true, Status = '0', FromAddress = 'zomer@octopus.org.il',
                ToAddress = 'zomer@octopus.org.il', Subject = 'תזמון "רשות המסים - בדיקה": נשלחה (1 רשויות)', MessageDate = Datetime.now(),
                TextBody = 'מצב: נשלחה\nהבקשה הרוחבית: https://htl3.my.salesforce.com/' + br.Id + '\nאין הרצות נוספות.'),
            new EmailMessage(ParentId = cs.get('action').Id, Incoming = true, Status = '0', FromAddress = 'zomer@octopus.org.il',
                ToAddress = 'zomer@octopus.org.il', Subject = 'תזמון ממתין לאישור: רשות המסים - בדיקה', TextBody = 'לא נשלח דבר.',
                MessageDate = Datetime.now())
        };
        Test.stopTest();

        Map<Id, Case> got = new Map<Id, Case>([SELECT Id, ParentId, Status, IsClosed, close_reason__c, HTL_Link_Method__c, HTL_Mail_Category__c,
                                                      HTL_Deadline_Status__c, RecordType.DeveloperName FROM Case WHERE Id IN :cs.values()]);
        Case copy = got.get(cs.get('copy').Id);
        System.assertEquals(req.Id, copy.ParentId, 'errors=' + HtlEmailRouter.errors);
        System.assertEquals('bcc-copy', copy.HTL_Link_Method__c);
        System.assertEquals(HtlEmailRouter.S_LINKED, copy.Status);
        System.assertEquals('סגור', copy.HTL_Deadline_Status__c);

        Case result = got.get(cs.get('result').Id);
        System.assert(result.IsClosed);
        System.assertEquals(HtlEmailRouter.R_NOISE, result.close_reason__c);
        System.assertEquals(req.Id, result.ParentId);
        System.assertEquals('schedule-notice', result.HTL_Link_Method__c);
        System.assertEquals('סגור', result.HTL_Deadline_Status__c);

        Case action = got.get(cs.get('action').Id);
        System.assertEquals(HtlMailClassifier.C_INQUIRY, action.HTL_Mail_Category__c);
        System.assertEquals('generalRT', action.RecordType.DeveloperName);
        System.assert(!action.IsClosed);

        // הבקשה עצמה לא משתנה
        Case r = [SELECT Status, Request_d__c FROM Case WHERE Id = :req.Id];
        System.assertEquals(HtlEmailRouter.S_SENT, r.Status);
        System.assertEquals(Date.today(), r.Request_d__c);
    }
}
