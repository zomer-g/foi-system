@IsTest
private class HtlManualLinkTest {

    static Case newCase(Id owner, Id rt, String subject, Date reqDate) {
        Case c = new Case(OwnerId = owner, Subject = subject, Origin = 'Request', Request_d__c = reqDate);
        if (rt != null) c.RecordTypeId = rt;
        insert c;
        return c;
    }

    @IsTest
    static void linksReplyToHtlRequestAndUpdatesDeadline() {
        Id htl = HtlEmailRouter.htlUserId();
        HtlEmailRouter.disabled = true;
        Date d0 = Date.today().addDays(-20);
        Case req = newCase(htl, HtlEmailRouter.htlRecordTypeId(), 'בקשת חופש מידע - חניונים עירוניים', d0);
        req.Status = HtlEmailRouter.S_SENT;
        req.HTL_Email_Type__c = HtlEmailRouter.T_REQUEST;
        update req;
        Case reply = newCase(htl, null, 'מענה לפנייתך', null);
        insert new EmailMessage(ParentId = reply.Id, Subject = 'מענה לפנייתך | סימוכין 2015-26-0999', FromAddress = 'a@city.muni.il',
            ToAddress = 'foi@htl.org.il', Incoming = true, MessageDate = Datetime.now().addDays(-2), Status = '0',
            TextBody = 'המועד למתן מענה מוארך בזאת ב-30 ימים נוספים.');
        HtlEmailRouter.disabled = false;

        Test.startTest();
        HtlManualLink.Context ctx = HtlManualLink.load(reply.Id, null);
        System.assertEquals(HtlEmailRouter.T_EXT_B, ctx.suggestedType);
        System.assert(!ctx.requests.isEmpty());
        System.assertEquals(1, HtlManualLink.find(reply.Id, 'חניונים').size());
        HtlManualLink.link(reply.Id, req.Id, HtlEmailRouter.T_EXT_B, Date.today().addDays(-2));
        Test.stopTest();

        Case r = [SELECT ParentId, Status, HTL_Email_Type__c, HTL_Link_Method__c FROM Case WHERE Id = :reply.Id];
        System.assertEquals(req.Id, r.ParentId);
        System.assertEquals(HtlEmailRouter.S_LINKED, r.Status);
        System.assertEquals('manual', r.HTL_Link_Method__c);
        Case q = [SELECT Status, EB_d__c, Authority_Ref__c, HTL_Legal_Deadline__c FROM Case WHERE Id = :req.Id];
        System.assertEquals(HtlEmailRouter.S_EXT_B, q.Status);
        System.assertEquals(Date.today().addDays(-2), q.EB_d__c);
        System.assertEquals('2015-26-0999', q.Authority_Ref__c);
        System.assertEquals(d0.addDays(60), q.HTL_Legal_Deadline__c);
    }

    @IsTest
    static void correctsAWrongAutomaticClassification() {
        Id htl = HtlEmailRouter.htlUserId();
        Date d0 = Date.today().addDays(-40);
        Date mailDay = Date.today().addDays(-3);
        HtlEmailRouter.disabled = true;
        // מצב שהנתב השאיר: מענה סווג כארכה 7ב, והבקשה קיבלה תאריך ארכה וסטטוס ארכה
        Case req = newCase(htl, HtlEmailRouter.htlRecordTypeId(), 'בקשת חופש מידע - שכר בכירים', d0);
        req.Status = HtlEmailRouter.S_EXT_B;
        req.EB_d__c = mailDay;
        req.Receipt_d__c = d0.addDays(1);
        req.HTL_Email_Type__c = HtlEmailRouter.T_REQUEST;
        update req;
        Case reply = newCase(htl, HtlEmailRouter.htlRecordTypeId(), 'עדכון', null);
        reply.ParentId = req.Id;
        reply.HTL_Email_Type__c = HtlEmailRouter.T_EXT_B;
        reply.HTL_Link_Method__c = 'body';
        update reply;
        insert new EmailMessage(ParentId = reply.Id, Subject = 'עדכון', FromAddress = 'a@mof.gov.il', ToAddress = 'foi@htl.org.il',
            Incoming = true, MessageDate = Datetime.newInstance(mailDay, Time.newInstance(10, 0, 0, 0)), Status = '0',
            TextBody = 'מצורפת ההחלטה. בהמשך להודעת הארכה.');
        HtlEmailRouter.disabled = false;

        HtlManualLink.Context ctx = HtlManualLink.load(reply.Id, null);
        System.assert(ctx.isLinked);
        System.assertEquals(HtlEmailRouter.T_EXT_B, ctx.detectedType);
        System.assertEquals(req.Id, ctx.requests[0].id);

        HtlManualLink.link(reply.Id, req.Id, HtlEmailRouter.T_DECISION, mailDay);
        Case q = [SELECT Status, EB_d__c, Approve_d__c, HTL_Legal_Deadline__c FROM Case WHERE Id = :req.Id];
        System.assertEquals(null, q.EB_d__c, 'תאריך הארכה השגוי הוסר');
        System.assertEquals(mailDay, q.Approve_d__c);
        System.assertEquals(HtlEmailRouter.S_DECIDED, q.Status);
        System.assertEquals(mailDay.addDays(15), q.HTL_Legal_Deadline__c);
        Case r = [SELECT HTL_Email_Type__c, HTL_Link_Method__c FROM Case WHERE Id = :reply.Id];
        System.assertEquals(HtlEmailRouter.T_DECISION, r.HTL_Email_Type__c);
        System.assertEquals('manual', r.HTL_Link_Method__c);

        // ארכה שמענה אחר מגבה לא מוסרת
        Case other = newCase(htl, HtlEmailRouter.htlRecordTypeId(), 'ארכה', null);
        HtlEmailRouter.disabled = true;
        other.ParentId = req.Id;
        other.HTL_Email_Type__c = HtlEmailRouter.T_EXT_B;
        update other;
        req.EB_d__c = mailDay;
        update req;
        HtlEmailRouter.disabled = false;
        HtlManualLink.link(reply.Id, req.Id, HtlEmailRouter.T_EXT_B, mailDay);
        HtlManualLink.link(reply.Id, req.Id, HtlEmailRouter.T_OTHER, mailDay);
        System.assertEquals(mailDay, [SELECT EB_d__c FROM Case WHERE Id = :req.Id].EB_d__c);
    }

    @IsTest
    static void linksReplyToZomerRequestAndRejectsBadInput() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        HtlEmailRouter.disabled = true;
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        Case req = newCase(zomer, reqRt, 'בקשת חופש מידע - מכרזי ניקיון', Date.today().addDays(-5));
        req.Status = 'New'; // בקשה שכבר נשלחה (בקשה ידנית חדשה נפתחת כטיוטה)
        update req;
        Case reply = newCase(zomer, reqRt, 'החלטה', null);
        HtlEmailRouter.disabled = false;

        HtlManualLink.link(reply.Id, req.Id, HtlEmailRouter.T_DECISION, Date.today());
        Case q = [SELECT Status, Approve_d__c FROM Case WHERE Id = :req.Id];
        System.assertEquals(Date.today(), q.Approve_d__c);
        System.assertEquals('New', q.Status);

        try {
            HtlManualLink.link(req.Id, req.Id, HtlEmailRouter.T_DECISION, null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assert(true);
        }
        try {
            HtlManualLink.link(reply.Id, req.Id, 'לא קיים', null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assert(true);
        }
        Case other = newCase(zomer, reqRt, 'עוד מענה', null);
        try {
            HtlManualLink.link(other.Id, reply.Id, HtlEmailRouter.T_DECISION, null);
            System.assert(false, 'expected an error');
        } catch (AuraHandledException e) {
            System.assert(true);
        }
    }
}