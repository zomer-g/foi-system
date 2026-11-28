Map<String, Integer> n = new Map<String, Integer>();
Set<Id> seen = new Set<Id>();
for (EmailMessage e : [SELECT ParentId, FromAddress, Subject, TextBody, HtmlBody, Headers, Incoming FROM EmailMessage
                       WHERE Parent.Owner.Username = 'zomer@octopus.org.il' AND Parent.HTL_Mail_Category__c = null AND Parent.ParentId = null
                         AND Parent.IsClosed = false AND Incoming = true
                         AND (FromAddress LIKE 'net%hamishpat%' OR FromAddress LIKE '%netcourt%' OR Subject LIKE '%החלטה%' OR Subject LIKE '%פסק דין%' OR Subject LIKE '%כתב תביעה%' OR Subject LIKE '%זימון%')
                       ORDER BY MessageDate LIMIT 400]) {
    if (seen.contains(e.ParentId)) continue;
    seen.add(e.ParentId);
    String c = HtlMailClassifier.classify(e, false);
    String k = c + ' :: ' + e.FromAddress.toLowerCase() + ' | ' + (e.Subject == null ? '' : e.Subject.left(50));
    n.put(k, (n.containsKey(k) ? n.get(k) : 0) + 1);
}
for (String k : n.keySet()) System.debug('CHK ' + n.get(k) + ' ' + k);
