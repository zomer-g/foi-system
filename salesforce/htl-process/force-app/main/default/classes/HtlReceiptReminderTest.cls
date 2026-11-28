@IsTest
private class HtlReceiptReminderTest {

    static Case request(String subject, Date sent, String toAddr) {
        Case c = new Case(Subject = subject, OwnerId = HtlEmailRouter.htlUserId(), Origin = 'Request',
                          RecordTypeId = HtlEmailRouter.htlRecordTypeId(), Status = HtlEmailRouter.S_SENT,
                          HTL_Email_Type__c = HtlEmailRouter.T_REQUEST, Request_d__c = sent);
        insert c;
        insert new EmailMessage(ParentId = c.Id, Subject = subject, FromAddress = 'foi@htl.org.il', ToAddress = toAddr,
                                Incoming = false, Status = '3', MessageDate = Datetime.newInstance(sent, Time.newInstance(10, 0, 0, 0)),
                                TextBody = 'x');
        return c;
    }

    static Integer tasks(Id caseId) {
        return [SELECT COUNT() FROM Task WHERE WhatId = :caseId AND Subject LIKE :(HtlReceiptReminder.TASK_PREFIX + '%')];
    }

    @IsTest
    static void onlyUnansweredRequestsInTheWindowGetOneTask() {
        HtlEmailRouter.disabled = true;
        Date d20 = Date.today().addDays(-20);
        Case waiting = request('יומני שרים', d20, 'foi@justice.gov.il');
        Case fresh = request('נסיעות', Date.today().addDays(-5), 'foi@justice.gov.il');
        Case old = request('דוחות ביקורת', Date.today().addDays(-45), 'foi@justice.gov.il');

        Case receipt = request('מינויים', d20, 'foi@mof.gov.il');
        receipt.Receipt_d__c = d20.addDays(2);
        update receipt;

        Case replied = request('תקציבים', d20, 'foi@health.gov.il');
        insert new EmailMessage(ParentId = replied.Id, Subject = 'RE: תקציבים', FromAddress = 'foi@health.gov.il',
                                ToAddress = 'foi@htl.org.il', Incoming = true, Status = '0', TextBody = 'x');

        Case withReply = request('מכרזים', d20, 'foi@mot.gov.il');
        insert new Case(Subject = 'מענה', OwnerId = HtlEmailRouter.htlUserId(), ParentId = withReply.Id, Status = HtlEmailRouter.S_LINKED);

        // עותק תאום שקיבל את התשובה
        Case twin = request('שימוש במסוקים', d20, 'foi@idf.il');
        Case twinCopy = request('בקשת חופש מידע - שימוש במסוקים', d20, 'foi@idf.il');
        twinCopy.Receipt_d__c = d20.addDays(1);
        update twinCopy;

        Case scheduled = request('מתוזמנת', d20, 'foi@police.gov.il');
        scheduled.Status = 'מתוזמנת';
        update scheduled;
        HtlEmailRouter.disabled = false;

        Test.startTest();
        Integer created = HtlReceiptReminder.run();
        Integer again = HtlReceiptReminder.run();
        Test.stopTest();

        System.assertEquals(1, created);
        System.assertEquals(0, again);
        System.assertEquals(1, tasks(waiting.Id));
        for (Case c : new List<Case>{ fresh, old, receipt, replied, withReply, twin, scheduled }) System.assertEquals(0, tasks(c.Id), c.Subject);
        Task t = [SELECT OwnerId, ActivityDate, Description FROM Task WHERE WhatId = :waiting.Id AND Subject LIKE :(HtlReceiptReminder.TASK_PREFIX + '%')];
        System.assertEquals(HtlEmailRouter.htlUserId(), t.OwnerId);
        System.assertEquals(Date.today(), t.ActivityDate);
    }

    @IsTest
    static void dailyJobRunsTheCheck() {
        HtlEmailRouter.disabled = true;
        Case waiting = request('יומני שרים', Date.today().addDays(-14), 'foi@justice.gov.il');
        HtlEmailRouter.disabled = false;
        Test.startTest();
        new HtlDeadlineJob().execute(null);
        Test.stopTest();
        System.assertEquals(1, tasks(waiting.Id));
    }
}
