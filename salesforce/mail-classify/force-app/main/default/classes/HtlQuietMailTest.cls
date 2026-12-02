@IsTest
private class HtlQuietMailTest {

    static final String FROM_COURT = 'DecisionsPublishing@court.gov.il';
    static final String SUBJ = 'עדכון אודות שינוי רמת החסיון של תיק';

    // a case of another mailbox (the running user; not foi@ or התמנון), as Email-to-Case opens it
    static Case newCase(String subject) {
        return new Case(RecordTypeId = HtlEmailRouter.requestRecordTypeId(), Origin = 'Request', Status = 'New', Subject = subject);
    }

    static EmailMessage mail(Id caseId, String fromAddr, String subject) {
        return new EmailMessage(ParentId = caseId, Incoming = true, Status = '0', FromAddress = fromAddr, Subject = subject,
                                TextBody = 'נבקש לעדכנכם כי בתיקים הבאים חל שינוי', MessageDate = Datetime.now());
    }

    @IsTest
    static void ruleNeedsTheCourtAndTheSubject() {
        System.assert(HtlQuietMail.isQuiet(FROM_COURT, SUBJ));
        System.assert(HtlQuietMail.isQuiet('decisionspublishing@court.gov.il ', 'שינוי רמת החיסיון'));
        System.assert(!HtlQuietMail.isQuiet('person@example.com', SUBJ), 'a person asking about a privilege level is an inquiry');
        System.assert(!HtlQuietMail.isQuiet(FROM_COURT, 'החלטה בתיק'));
        System.assert(!HtlQuietMail.isQuiet('x@court.gov.il.example.com', SUBJ));
        System.assert(!HtlQuietMail.isQuiet(null, SUBJ));
    }

    @IsTest
    static void courtNoticeIsSavedClassifiedAndClosed() {
        Case notice = newCase(SUBJ);
        Case person = newCase(SUBJ);
        insert new List<Case>{ notice, person };
        Test.startTest();
        insert new List<EmailMessage>{ mail(notice.Id, FROM_COURT, SUBJ), mail(person.Id, 'person@example.com', SUBJ) };
        Test.stopTest();
        Case n = [SELECT IsClosed, close_reason__c, HTL_Mail_Category__c, RecordType.DeveloperName FROM Case WHERE Id = :notice.Id];
        System.assertEquals(HtlMailClassifier.C_NOTICE, n.HTL_Mail_Category__c);
        System.assertEquals('TollatRT', n.RecordType.DeveloperName);
        System.assert(n.IsClosed);
        System.assertEquals(HtlMailClassifier.R_NOTICE, n.close_reason__c);
        System.assertEquals(1, [SELECT COUNT() FROM EmailMessage WHERE ParentId = :notice.Id], 'the mail itself is kept');
        Case p = [SELECT IsClosed, HTL_Mail_Category__c FROM Case WHERE Id = :person.Id];
        System.assertEquals(null, p.HTL_Mail_Category__c);
        System.assert(!p.IsClosed);
    }

    @IsTest
    static void aNoticeInsideAnExistingThreadLeavesTheCaseAlone() {
        Case c = newCase('בקשה להסרה');
        insert c;
        insert mail(c.Id, 'person@example.com', 'בקשה להסרה');
        insert mail(c.Id, FROM_COURT, SUBJ);
        System.assertEquals(null, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :c.Id].HTL_Mail_Category__c);
    }

    @IsTest
    static void disabledDoesNothing() {
        Case c = newCase(SUBJ);
        insert c;
        HtlQuietMail.disabled = true;
        insert mail(c.Id, FROM_COURT, SUBJ);
        System.assertEquals(null, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :c.Id].HTL_Mail_Category__c);
    }

    @IsTest
    static void batchReclassifiesSavedNotices() {
        HtlQuietMail.disabled = true; // as the notices saved before this existed
        Case open = newCase(SUBJ);
        Case closed = newCase(SUBJ);
        Case person = newCase('שאלה על שינוי רמת החיסיון');
        insert new List<Case>{ open, closed, person };
        insert new List<EmailMessage>{ mail(open.Id, FROM_COURT, SUBJ), mail(closed.Id, FROM_COURT, SUBJ),
                                       mail(person.Id, 'person@example.com', 'שאלה על שינוי רמת החיסיון') };
        update new Case(Id = closed.Id, Status = 'Closed', close_reason__c = HtlEmailRouter.R_NOISE);
        HtlQuietMail.disabled = false;
        List<Id> ids = new List<Id>{ open.Id, closed.Id, person.Id };

        HtlQuietMailBatch dry = new HtlQuietMailBatch(true);
        dry.execute(null, [SELECT Id, IsClosed, Status FROM Case WHERE Id IN :ids]);
        System.assertEquals(1, dry.counts.get('quiet'));
        System.assertEquals(1, dry.counts.get('quiet (closed)'));
        System.assertEquals(1, dry.counts.get('skipped'));
        System.assertEquals(null, [SELECT HTL_Mail_Category__c FROM Case WHERE Id = :open.Id].HTL_Mail_Category__c);

        Test.startTest();
        Database.executeBatch(new HtlQuietMailBatch(false), 200);
        Test.stopTest();
        Map<Id, Case> got = new Map<Id, Case>([SELECT Id, IsClosed, close_reason__c, HTL_Mail_Category__c, RecordType.DeveloperName
                                              FROM Case WHERE Id IN :ids]);
        System.assertEquals(HtlMailClassifier.C_NOTICE, got.get(open.Id).HTL_Mail_Category__c);
        System.assert(got.get(open.Id).IsClosed);
        System.assertEquals(HtlMailClassifier.R_NOTICE, got.get(open.Id).close_reason__c);
        System.assertEquals(HtlMailClassifier.C_NOTICE, got.get(closed.Id).HTL_Mail_Category__c);
        System.assertEquals('TollatRT', got.get(closed.Id).RecordType.DeveloperName);
        System.assertEquals(HtlEmailRouter.R_NOISE, got.get(closed.Id).close_reason__c, 'a closed case keeps its close reason');
        System.assertEquals(null, got.get(person.Id).HTL_Mail_Category__c);
    }
}
