// קריאה בלבד: מריץ את המסווג על המייל הראשון בכל תיק נכנס של התמנון ב-90 הימים האחרונים, בלי לשמור
Set<String> froms = new Set<String>();
for (EmailMessage e : [SELECT FromAddress FROM EmailMessage WHERE Incoming = true AND Parent.Owner.Username = 'zomer@octopus.org.il'
                       AND Parent.CreatedDate = LAST_N_DAYS:90]) {
    if (e.FromAddress != null) froms.add(e.FromAddress.toLowerCase());
}
Set<String> comm = new Set<String>();
for (Contact c : [SELECT Email FROM Contact WHERE Email IN :froms AND AccountId != null]) comm.add(c.Email.toLowerCase());
Set<Id> seen = new Set<Id>();
Map<String, Integer> n = new Map<String, Integer>();
List<String> ex = new List<String>();
for (EmailMessage e : [SELECT ParentId, FromAddress, Subject, TextBody, HtmlBody, Headers, Parent.ParentId FROM EmailMessage
                       WHERE Incoming = true AND Parent.Owner.Username = 'zomer@octopus.org.il' AND Parent.CreatedDate = LAST_N_DAYS:90
                       ORDER BY MessageDate]) {
    if (seen.contains(e.ParentId)) continue;
    seen.add(e.ParentId);
    String f = e.FromAddress == null ? '' : e.FromAddress.toLowerCase();
    String c = e.Parent.ParentId != null ? 'FOI(linked)' : String.valueOf(HtlMailClassifier.classify(e, comm.contains(f)) == null ? 'none(own address)' : HtlMailClassifier.classify(e, comm.contains(f)));
    n.put(c, (n.containsKey(c) ? n.get(c) : 0) + 1);
    if (c != 'Spam' && c != 'Confidentiality_Notice') ex.add(c + ' :: ' + f + ' | ' + (e.Subject == null ? '' : e.Subject.left(70)));
}
System.debug('DRY counts ' + JSON.serialize(n));
for (String s : ex) System.debug('DRY ' + s);
