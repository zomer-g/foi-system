/**
 * הרצה חד-פעמית על ההיסטוריה: מעביר את כל המיילים בתיקים של הצלחה דרך HtlEmailRouter
 * בסדר כרונולוגי, כך שבקשות נוצרות לפני המענים שלהן.
 * Database.executeBatch(new HtlBackfillBatch(), 10);
 */
public without sharing class HtlBackfillBatch implements Database.Batchable<SObject> {

    public Database.QueryLocator start(Database.BatchableContext bc) {
        Id htl = HtlEmailRouter.htlUserId();
        return Database.getQueryLocator([
            SELECT Id, ParentId, Incoming, FromAddress, ToAddress, CcAddress, Subject, MessageDate, MessageIdentifier, Headers, TextBody, HtmlBody
            FROM EmailMessage
            WHERE Parent.OwnerId = :htl
            ORDER BY MessageDate ASC
        ]);
    }

    public void execute(Database.BatchableContext bc, List<EmailMessage> scope) {
        HtlEmailRouter.route(scope);
    }

    public void finish(Database.BatchableContext bc) {
    }
}
