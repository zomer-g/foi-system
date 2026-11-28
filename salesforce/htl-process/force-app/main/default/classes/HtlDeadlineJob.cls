/**
 * ריצה יומית: לכל בקשה פתוחה של הצלחה שהמועד לפי החוק חלף בשבוע האחרון
 * נוצרת משימה לבעלים ("חלף המועד - לשקול התראה לפני עתירה"). בקשה מקבלת משימה אחת לכל מועד.
 * System.schedule('HTL deadline check', '0 0 7 * * ?', new HtlDeadlineJob());
 */
public without sharing class HtlDeadlineJob implements Schedulable {

    public static final String TASK_PREFIX = 'חלף המועד לפי סעיף 7';

    public void execute(SchedulableContext sc) {
        run();
        HtlReceiptReminder.run();
    }

    public static Integer run() {
        Id rt = HtlEmailRouter.htlRecordTypeId();
        Date weekAgo = Date.today().addDays(-7);
        List<Case> overdue = [
            SELECT Id, OwnerId, CaseNumber, Subject, HTL_Legal_Deadline__c
            FROM Case
            WHERE RecordTypeId = :rt AND IsClosed = false AND ParentId = null
              AND HTL_Legal_Deadline__c < TODAY AND HTL_Legal_Deadline__c >= :weekAgo
        ];
        if (overdue.isEmpty()) return 0;

        Map<Id, Set<Date>> existing = new Map<Id, Set<Date>>();
        for (Task t : [SELECT WhatId, ActivityDate FROM Task
                       WHERE WhatId IN :overdue AND Subject LIKE :(TASK_PREFIX + '%')]) {
            if (!existing.containsKey(t.WhatId)) existing.put(t.WhatId, new Set<Date>());
            existing.get(t.WhatId).add(t.ActivityDate);
        }

        List<Task> tasks = new List<Task>();
        for (Case c : overdue) {
            Date due = c.HTL_Legal_Deadline__c.addDays(1);
            if (existing.containsKey(c.Id) && existing.get(c.Id).contains(due)) continue;
            tasks.add(new Task(
                WhatId = c.Id,
                OwnerId = c.OwnerId,
                Subject = TASK_PREFIX + ' - ' + c.Subject.left(200),
                ActivityDate = due,
                Status = 'Not Started',
                Description = 'המועד האחרון לפי החוק (' + c.HTL_Legal_Deadline__c.format() + ') חלף ולא התקבל מענה. לשקול תזכורת, התראה לפני עתירה או עתירה בשל אי מתן מענה.'
            ));
        }
        if (!tasks.isEmpty()) insert tasks;
        return tasks.size();
    }
}
