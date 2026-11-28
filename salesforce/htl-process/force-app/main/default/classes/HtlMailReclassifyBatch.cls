/**
 * סיווג חד-פעמי של תיקים קיימים של התמנון לפי אותם כללים (HtlMailClassifier), לפי המייל הנכנס הראשון בתיק.
 * תיק פתוח מקבל את הטיפול המלא (סוג רשומה, וסגירה להודעת חיסיון ולספאם).
 * תיק שכבר סגור מקבל רק את סוג הפנייה וסוג הרשומה; הסטטוס וסיבת הסגירה שלו לא משתנים.
 * dryRun = true: רק סופר, לא שומר. הספירות נכתבות ל-debug log בסוף.
 *   Database.executeBatch(new HtlMailReclassifyBatch(true), 50);
 * recheckFoi = true: בודק מחדש תיקים שכבר סווגו "בקשת מידע" בלי בקשה ובלי מענים מקושרים, ומשנה רק כשהכללים נותנים סוג אחר
 * (למשל אחרי שהוחמר הכלל של "ממונה מוכר").
 */
public without sharing class HtlMailReclassifyBatch implements Database.Batchable<SObject>, Database.Stateful {

    public Boolean dryRun;
    public Map<String, Integer> counts = new Map<String, Integer>();
    public List<String> errors = new List<String>();

    public Boolean recheckFoi = false;

    public HtlMailReclassifyBatch(Boolean dryRun) { this.dryRun = dryRun; }
    public HtlMailReclassifyBatch(Boolean dryRun, Boolean recheckFoi) { this.dryRun = dryRun; this.recheckFoi = recheckFoi; }

    public Database.QueryLocator start(Database.BatchableContext bc) {
        Id zomer = HtlEmailRouter.zomerUserId();
        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        if (recheckFoi) {
            return Database.getQueryLocator([
                SELECT Id, IsClosed, Status, RecordTypeId, Origin
                FROM Case
                WHERE OwnerId = :zomer AND HTL_Mail_Category__c = :HtlMailClassifier.C_FOI AND ParentId = null AND Request_d__c = null
                  AND HTL_Bulk_Request__c = null
            ]);
        }
        return Database.getQueryLocator([
            SELECT Id, IsClosed, Status, RecordTypeId, Origin
            FROM Case
            WHERE OwnerId = :zomer AND RecordTypeId = :reqRt AND ParentId = null AND Request_d__c = null
              AND HTL_Bulk_Request__c = null AND SuppliedEmail != null AND HTL_Mail_Category__c = null
        ]);
    }

    public void execute(Database.BatchableContext bc, List<Case> scope) {
        Map<Id, Case> byId = new Map<Id, Case>(scope);
        Map<Id, EmailMessage> first = new Map<Id, EmailMessage>();
        for (EmailMessage e : [SELECT ParentId, FromAddress, Subject, TextBody, HtmlBody, Headers, Incoming
                               FROM EmailMessage WHERE ParentId IN :byId.keySet() ORDER BY MessageDate]) {
            // רק תיק שנפתח במייל נכנס
            if (!first.containsKey(e.ParentId)) first.put(e.ParentId, e);
        }
        Set<String> froms = new Set<String>();
        for (EmailMessage e : first.values()) froms.add(e.FromAddress);
        HtlMailClassifier.preloadCommissioners(froms);

        // תיק שיש לו מענים מקושרים הוא ראש שרשור של בקשה: לא נוגעים
        Set<Id> heads = new Set<Id>();
        if (recheckFoi) for (Case ch : [SELECT ParentId FROM Case WHERE ParentId IN :byId.keySet()]) heads.add(ch.ParentId);

        List<Case> updates = new List<Case>();
        for (Case c : scope) {
            if (heads.contains(c.Id)) continue;
            EmailMessage e = first.get(c.Id);
            String cat = (e == null || !e.Incoming) ? null
                : HtlMailClassifier.classify(e, HtlMailClassifier.isCommissioner(e.FromAddress));
            String key = (cat == null ? 'skipped' : cat) + (c.IsClosed ? ' (closed)' : '');
            counts.put(key, (counts.containsKey(key) ? counts.get(key) : 0) + 1);
            if (cat == null || (recheckFoi && cat == HtlMailClassifier.C_FOI)) continue;
            Case u = new Case(Id = c.Id);
            HtlMailClassifier.apply(u, cat);
            if (c.IsClosed) u = new Case(Id = c.Id, HTL_Mail_Category__c = u.HTL_Mail_Category__c, RecordTypeId = u.RecordTypeId);
            updates.add(u);
        }
        if (dryRun || updates.isEmpty()) return;
        for (Database.SaveResult sr : Database.update(updates, false)) {
            if (!sr.isSuccess() && errors.size() < 50) errors.add(sr.getId() + ': ' + sr.getErrors());
        }
    }

    public void finish(Database.BatchableContext bc) {
        System.debug(LoggingLevel.ERROR, 'HtlMailReclassifyBatch dryRun=' + dryRun + ' counts=' + JSON.serialize(counts) + ' errors=' + errors);
    }
}
