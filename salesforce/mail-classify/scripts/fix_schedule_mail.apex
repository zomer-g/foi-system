// מתקן תיקים שנפתחו ממייל שהמערכת עצמה שלחה אחרי שליחה מתוזמנת (עותק BCC של הבקשה / הודעת התזמון),
// כמו ש-HtlEmailRouter עושה מעכשיו למיילים חדשים. DRY = true לא שומר כלום.
// ביטול: ParentId = null, HTL_Link_Method__c = null, Status = 'New' לתיקים שמודפסים כאן (כולם היו New).
Boolean DRY = true;
Id zomer = HtlEmailRouter.zomerUserId();
Id reqRt = HtlEmailRouter.requestRecordTypeId();
Map<Id, EmailMessage> first = new Map<Id, EmailMessage>();
for (EmailMessage e : [SELECT ParentId, Parent.CaseNumber, Parent.Status, MessageIdentifier, Subject, TextBody, HtmlBody, MessageDate
                       FROM EmailMessage WHERE Incoming = true AND FromAddress LIKE '%octopus.org.il'
                       AND Parent.OwnerId = :zomer AND Parent.ParentId = null AND Parent.IsClosed = false
                       AND CreatedDate >= 2026-10-01T00:00:00Z ORDER BY MessageDate]) {
    if (!first.containsKey(e.ParentId)) first.put(e.ParentId, e);
}
Set<String> mids = new Set<String>();
for (EmailMessage e : first.values()) if (e.MessageIdentifier != null) mids.add(e.MessageIdentifier);
Map<String, Id> sent = new Map<String, Id>();
for (EmailMessage m : [SELECT MessageIdentifier, ParentId FROM EmailMessage WHERE Incoming = false AND MessageIdentifier IN :mids]) sent.put(m.MessageIdentifier, m.ParentId);

List<Case> ups = new List<Case>();
for (EmailMessage e : first.values()) {
    String s = e.Subject == null ? '' : e.Subject.trim();
    Id copyOf = sent.get(e.MessageIdentifier);
    Case u = new Case(Id = e.ParentId);
    if (copyOf != null && copyOf != e.ParentId) {
        u.ParentId = copyOf; u.HTL_Link_Method__c = 'bcc-copy'; u.Status = HtlEmailRouter.S_LINKED;
        u.RecordTypeId = reqRt; u.HTL_Email_Type__c = HtlEmailRouter.T_REQUEST;
    } else if (Pattern.compile('^(תזמון ממתין לאישור|הרצת תזמון נכשלה):').matcher(s).find()) {
        u.HTL_Email_Type__c = HtlEmailRouter.T_NOISE;
        HtlMailClassifier.apply(u, HtlMailClassifier.C_INQUIRY);
    } else if (Pattern.compile('^תזמון ".*": ').matcher(s).find()) {
        u.HTL_Email_Type__c = HtlEmailRouter.T_NOISE; u.Status = 'Closed'; u.close_reason__c = HtlEmailRouter.R_NOISE;
        Matcher m = Pattern.compile('הבקשה הרוחבית: \\S*/([a-zA-Z0-9]{15,18})\\b').matcher(e.TextBody == null ? '' : e.TextBody);
        if (m.find()) {
            List<Case> cs = [SELECT Id, CaseNumber FROM Case WHERE HTL_Bulk_Request__c = :m.group(1) AND ParentId = null LIMIT 2];
            if (cs.size() == 1 && cs[0].Id != e.ParentId) { u.ParentId = cs[0].Id; u.HTL_Link_Method__c = 'schedule-notice'; }
        }
    } else continue;
    System.debug('FIX ' + e.Parent.CaseNumber + ' [was ' + e.Parent.Status + '] -> ' + u + ' | ' + s);
    ups.add(u);
}
System.debug('FIX ' + ups.size() + ' cases' + (DRY ? ' (dry run)' : ''));
if (!DRY) for (Database.SaveResult sr : Database.update(ups, false)) if (!sr.isSuccess()) System.debug('FIX fail ' + sr.getId() + ' ' + sr.getErrors());
