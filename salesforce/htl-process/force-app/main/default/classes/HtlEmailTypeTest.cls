@IsTest
private class HtlEmailTypeTest {

    static EmailMessage mail(Id caseId, String subject, String fromAddr, Boolean incoming, Datetime d, String body) {
        return new EmailMessage(ParentId = caseId, Subject = subject, FromAddress = fromAddr, ToAddress = 'someone@example.org',
            Incoming = incoming, MessageDate = d, Status = '0', TextBody = body);
    }

    static Case request(Id owner, Date filed) {
        Case req = new Case(OwnerId = owner, RecordTypeId = HtlEmailRouter.requestRecordTypeId(), Origin = 'Request', Status = 'New',
                            Subject = 'מפות הצפה בעיר', Request_d__c = filed);
        insert req;
        return req;
    }

    static HtlEmailType.Row rowOf(Id caseId, Id emailId) {
        for (Object o : (List<Object>) HtlEmailType.load(caseId).get('emails')) {
            HtlEmailType.Row r = (HtlEmailType.Row) o;
            if (r.id == emailId) return r;
        }
        return null;
    }

    @IsTest
    static void threadedMailShowsTheSystemTypeAndTheUserChangesIt() {
        Id owner = HtlEmailRouter.zomerUserId() ?? UserInfo.getUserId();
        Datetime t0 = Datetime.now().addDays(-5);
        Case req = request(owner, t0.date());
        insert mail(req.Id, req.Subject, 'zomer@octopus.org.il', false, t0, 'הבקשה');
        EmailMessage reply = mail(req.Id, 'עדכון בבקשה 233 בנושא מפות הצפה', 'foi@example.gov.il', true, t0.addDays(1),
            'פנייתך לקבלת מידע בנושא מפות הצפה התקבלה והועברה לטיפול הגורמים המקצועיים.');
        insert reply;

        HtlEmailType.Row r = rowOf(req.Id, reply.Id);
        System.assertEquals(HtlEmailRouter.T_RECEIPT, r.auto);
        System.assertEquals(HtlEmailRouter.T_RECEIPT, r.type);
        System.assertEquals(null, r.manual);
        // the mail we sent is not in the list
        System.assertEquals(1, ((List<Object>) HtlEmailType.load(req.Id).get('emails')).size());

        // it was really a decision: the receipt date it recorded goes, the decision date comes
        Case before = [SELECT Receipt_d__c FROM Case WHERE Id = :req.Id];
        Test.startTest();
        HtlEmailType.setType(req.Id, reply.Id, HtlEmailRouter.T_DECISION);
        Test.stopTest();
        Case q = [SELECT Receipt_d__c, Approve_d__c, Status FROM Case WHERE Id = :req.Id];
        if (before.Receipt_d__c == t0.addDays(1).date()) System.assertEquals(null, q.Receipt_d__c);
        System.assertEquals(t0.addDays(1).date(), q.Approve_d__c);
        r = rowOf(req.Id, reply.Id);
        System.assertEquals(HtlEmailRouter.T_DECISION, r.manual);
        System.assertEquals(HtlEmailRouter.T_DECISION, r.type);
        System.assertEquals(HtlEmailRouter.T_RECEIPT, r.auto);
    }

    @IsTest
    static void firstMailOfAReplyCaseAlsoRetypesTheReply() {
        Id owner = HtlEmailRouter.zomerUserId() ?? UserInfo.getUserId();
        Datetime t0 = Datetime.now().addDays(-20);
        Case req = request(owner, t0.date());
        Case child = new Case(OwnerId = owner, RecordTypeId = HtlEmailRouter.requestRecordTypeId(), Origin = 'Request',
                              Status = HtlEmailRouter.S_LINKED, Subject = 'מענה לפנייתך', ParentId = req.Id,
                              HTL_Email_Type__c = HtlEmailRouter.T_OTHER);
        insert child;
        EmailMessage m = mail(child.Id, 'מענה לפנייתך', 'foi@example.gov.il', true, t0.addDays(10), 'שלום, המועד למענה הוארך ב-30 ימים.');
        insert m;
        HtlEmailType.Row r = rowOf(req.Id, m.Id);
        System.assert(r.opensReply);
        System.assertEquals(HtlEmailRouter.T_OTHER, r.recorded);
        System.assertEquals(HtlEmailRouter.T_OTHER, r.type);
        System.assertEquals(HtlEmailRouter.T_EXT_B, r.auto);

        HtlEmailType.setType(child.Id, m.Id, HtlEmailRouter.T_EXT_B);
        System.assertEquals(HtlEmailRouter.T_EXT_B, [SELECT HTL_Email_Type__c FROM Case WHERE Id = :child.Id].HTL_Email_Type__c);
        System.assertEquals(t0.addDays(10).date(), [SELECT EB_d__c FROM Case WHERE Id = :req.Id].EB_d__c);
    }

    @IsTest
    static void unknownTypeOrMailIsRefused() {
        Case req = request(UserInfo.getUserId(), Date.today());
        EmailMessage m = mail(req.Id, 'x', 'foi@example.gov.il', true, Datetime.now(), 'x');
        insert m;
        try {
            HtlEmailType.setType(req.Id, m.Id, 'לא סוג');
            System.assert(false);
        } catch (HtlEmailType.TypeException e) {
            System.assert(e.getMessage().contains('לא מוכר'));
        }
        EmailMessage ours = mail(req.Id, 'x', 'foi@htl.org.il', true, Datetime.now(), 'x');
        insert ours;
        try {
            HtlEmailType.setType(req.Id, ours.Id, HtlEmailRouter.T_RECEIPT);
            System.assert(false);
        } catch (HtlEmailType.TypeException e) {
            System.assert(e.getMessage().contains('לא נמצא'));
        }
    }
}
