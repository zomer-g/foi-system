@IsTest
private class HtlMailReclassifyBatchTest {

    @IsTest
    static void classifiesExistingCasesAndKeepsClosedOnesClosed() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        HtlEmailRouter.disabled = true; // כמו תיקים ישנים שנכנסו לפני הסיווג
        Case spam = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 's', SuppliedEmail = 'no-reply@amazonaws.com');
        Case inq = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'i', SuppliedEmail = 'person@gmail.com');
        Case oldNoise = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'Closed',
                                 close_reason__c = HtlEmailRouter.R_NOISE, Subject = 'n', SuppliedEmail = 'decisionspublishing@court.gov.il');
        insert new List<Case>{ spam, inq, oldNoise };
        insert new List<EmailMessage>{
            new EmailMessage(ParentId = spam.Id, Incoming = true, Status = '0', FromAddress = 'no-reply@amazonaws.com', Subject = 'AWS', TextBody = 'x', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = inq.Id, Incoming = true, Status = '0', FromAddress = 'person@gmail.com', Subject = 'שאלה', TextBody = 'שלום', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = oldNoise.Id, Incoming = true, Status = '0', FromAddress = 'decisionspublishing@court.gov.il',
                             Subject = 'עדכון אודות שינוי רמת החסיון של תיק', TextBody = 'x', MessageDate = Datetime.now())
        };
        HtlEmailRouter.disabled = false;
        // מייל נכנס פותח מחדש תיק סגור; התיק הישן נסגר אחרי שהמייל כבר בתוכו
        update new Case(Id = oldNoise.Id, Status = 'Closed', close_reason__c = HtlEmailRouter.R_NOISE);

        // ריצת ניסיון לא משנה כלום
        HtlMailReclassifyBatch dry = new HtlMailReclassifyBatch(true);
        dry.execute(null, [SELECT Id, IsClosed, Status, RecordTypeId, Origin FROM Case WHERE Id IN :new List<Id>{ spam.Id, inq.Id, oldNoise.Id }]);
        System.assertEquals(1, dry.counts.get('Spam'));
        System.assertEquals(null, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :spam.Id].HTL_Mail_Category__c);

        Test.startTest();
        Database.executeBatch(new HtlMailReclassifyBatch(false), 50);
        Test.stopTest();

        Map<Id, Case> got = new Map<Id, Case>([SELECT Id, IsClosed, close_reason__c, HTL_Mail_Category__c, RecordType.DeveloperName
                                              FROM Case WHERE Id IN :new List<Id>{ spam.Id, inq.Id, oldNoise.Id }]);
        System.assertEquals(HtlMailClassifier.C_SPAM, got.get(spam.Id).HTL_Mail_Category__c);
        System.assert(got.get(spam.Id).IsClosed);
        System.assertEquals(HtlMailClassifier.R_SPAM, got.get(spam.Id).close_reason__c);
        System.assertEquals(HtlMailClassifier.C_INQUIRY, got.get(inq.Id).HTL_Mail_Category__c);
        System.assertEquals('generalRT', got.get(inq.Id).RecordType.DeveloperName);
        System.assert(!got.get(inq.Id).IsClosed);
        // תיק שכבר נסגר: סוג וסוג רשומה בלבד, סיבת הסגירה נשארת
        System.assertEquals(HtlMailClassifier.C_NOTICE, got.get(oldNoise.Id).HTL_Mail_Category__c);
        System.assertEquals('TollatRT', got.get(oldNoise.Id).RecordType.DeveloperName);
        System.assertEquals(HtlEmailRouter.R_NOISE, got.get(oldNoise.Id).close_reason__c);
    }

    @IsTest
    static void recheckMovesNonCommissionerFoiToInquiry() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        HtlEmailRouter.disabled = true;
        Case wrong = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'w',
                              SuppliedEmail = 'hello@visualping.io', HTL_Mail_Category__c = HtlMailClassifier.C_FOI);
        Case head = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'h',
                             SuppliedEmail = 'x@gmail.com', HTL_Mail_Category__c = HtlMailClassifier.C_FOI);
        insert new List<Case>{ wrong, head };
        insert new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'c', ParentId = head.Id);
        insert new List<EmailMessage>{
            new EmailMessage(ParentId = wrong.Id, Incoming = true, Status = '0', FromAddress = 'hello@visualping.io', Subject = 'Difference detected', TextBody = 'x', MessageDate = Datetime.now()),
            new EmailMessage(ParentId = head.Id, Incoming = true, Status = '0', FromAddress = 'x@gmail.com', Subject = 'שאלה', TextBody = 'x', MessageDate = Datetime.now())
        };
        HtlEmailRouter.disabled = false;
        Test.startTest();
        Database.executeBatch(new HtlMailReclassifyBatch(false, true), 50);
        Test.stopTest();
        System.assertEquals(HtlMailClassifier.C_INQUIRY, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :wrong.Id].HTL_Mail_Category__c);
        System.assertEquals(HtlMailClassifier.C_FOI, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :head.Id].HTL_Mail_Category__c);
    }
}
