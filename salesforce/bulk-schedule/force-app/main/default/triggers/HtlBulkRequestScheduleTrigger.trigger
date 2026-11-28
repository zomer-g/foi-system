/** הודעה לשולח כשהשליחה של הרצה מתוזמנת מסתיימת. */
trigger HtlBulkRequestScheduleTrigger on HTL_Bulk_Request__c (after update) {
    HtlBulkScheduleService.afterBulkUpdate(Trigger.new, Trigger.oldMap);
}
