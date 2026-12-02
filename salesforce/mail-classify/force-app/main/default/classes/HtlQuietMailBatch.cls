/**
 * סיווג חד-פעמי של הודעות "שינוי רמת החיסיון" שכבר נשמרו בתיבות שהמנתב לא מטפל בהן (תולעת המשפט),
 * לפי אותו כלל של HtlQuietMail, על המייל הראשון בתיק.
 * תיק פתוח: הודעת חיסיון, "תולעת המשפט", סגור ("הודעת חיסיון - לידיעה").
 * תיק שכבר סגור: רק סוג הפנייה וסוג הרשומה; הסטטוס וסיבת הסגירה שלו לא משתנים. Merged לא נוגעים.
 * dryRun = true: רק סופר. הספירות נכתבות ל-debug log בסוף.
 *   Database.executeBatch(new HtlQuietMailBatch(true), 200);
 */
public without sharing class HtlQuietMailBatch implements Database.Batchable<SObject>, Database.Stateful {

    public Boolean dryRun;
    public Map<String, Integer> counts = new Map<String, Integer>();
    public List<String> errors = new List<String>();

    public HtlQuietMailBatch(Boolean dryRun) { this.dryRun = dryRun; }

    public Database.QueryLocator start(Database.BatchableContext bc) {
        Set<Id> skip = new Set<Id>{ HtlEmailRouter.htlUserId(), HtlEmailRouter.zomerUserId() };
        skip.remove(null);
        return Database.getQueryLocator([
            SELECT Id, IsClosed, Status FROM Case
            WHERE ParentId = null AND HTL_Mail_Category__c = null AND OwnerId NOT IN :skip AND Status != 'Merged'
              AND Subject LIKE '%רמת ה%סיון%'
        ]);
    }

    public void execute(Database.BatchableContext bc, List<Case> scope) {
        Map<Id, Case> byId = new Map<Id, Case>(scope);
        Map<Id, EmailMessage> first = new Map<Id, EmailMessage>();
        for (EmailMessage e : [SELECT ParentId, FromAddress, Subject, Incoming FROM EmailMessage
                               WHERE ParentId IN :byId.keySet() ORDER BY MessageDate]) {
            if (!first.containsKey(e.ParentId)) first.put(e.ParentId, e);
        }
        List<Case> updates = new List<Case>();
        for (Case c : scope) {
            EmailMessage e = first.get(c.Id);
            Boolean quiet = e != null && e.Incoming && HtlQuietMail.isQuiet(e.FromAddress, e.Subject);
            String key = (quiet ? 'quiet' : 'skipped') + (c.IsClosed ? ' (closed)' : '');
            counts.put(key, (counts.containsKey(key) ? counts.get(key) : 0) + 1);
            if (!quiet) continue;
            Case u = new Case(Id = c.Id);
            HtlMailClassifier.apply(u, HtlMailClassifier.C_NOTICE);
            if (c.IsClosed) u = new Case(Id = c.Id, HTL_Mail_Category__c = u.HTL_Mail_Category__c, RecordTypeId = u.RecordTypeId);
            updates.add(u);
        }
        if (dryRun || updates.isEmpty()) return;
        for (Database.SaveResult sr : Database.update(updates, false)) {
            if (!sr.isSuccess() && errors.size() < 50) errors.add(sr.getId() + ': ' + sr.getErrors());
        }
    }

    public void finish(Database.BatchableContext bc) {
        System.debug(LoggingLevel.ERROR, 'HtlQuietMailBatch dryRun=' + dryRun + ' counts=' + JSON.serialize(counts) + ' errors=' + errors);
    }
}
