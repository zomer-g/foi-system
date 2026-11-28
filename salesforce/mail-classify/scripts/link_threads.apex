// נוצר ע"י link-data/make_links.py: מקשר מענים ועדכונים לבקשה / לראש השרשור
Id reqRt = HtlEmailRouter.requestRecordTypeId();
Map<String, List<String>> links = new Map<String, List<String>>();
Set<String> foiThreads = new Set<String>();
links.put('00001125', new List<String>{ '00005557' });
foiThreads.add('00001125');
links.put('00005542', new List<String>{ '00005543' });
links.put('00005736', new List<String>{ '00005737' });
links.put('00007786', new List<String>{ '00006185', '00008678' });
foiThreads.add('00007786');
links.put('00007470', new List<String>{ '00009897' });
foiThreads.add('00007470');
links.put('00007745', new List<String>{ '00009578' });
foiThreads.add('00007745');
links.put('00009069', new List<String>{ '00009105' });
links.put('00010093', new List<String>{ '00010092' });
links.put('00010456', new List<String>{ '00010588', '00012184' });
foiThreads.add('00010456');
links.put('00017956', new List<String>{ '00017955' });
foiThreads.add('00017956');
links.put('00024654', new List<String>{ '00025092' });
links.put('00025900', new List<String>{ '00026489' });
foiThreads.add('00025900');
links.put('00031691', new List<String>{ '00032314' });
foiThreads.add('00031691');
links.put('00034345', new List<String>{ '00034690' });
foiThreads.add('00034345');
links.put('00001252', new List<String>{ '00001147', '00006509', '00007713' });
foiThreads.add('00001252');
links.put('00025267', new List<String>{ '00025269' });
foiThreads.add('00025267');
links.put('00028825', new List<String>{ '00028872' });
foiThreads.add('00028825');
Set<String> nums = new Set<String>(links.keySet());
for (List<String> cs : links.values()) nums.addAll(cs);
Map<String, Case> byNum = new Map<String, Case>();
for (Case c : [SELECT Id, CaseNumber, RecordTypeId, ParentId, HTL_Mail_Category__c, Owner.Username FROM Case WHERE CaseNumber IN :nums]) byNum.put(c.CaseNumber, c);
List<Case> ups = new List<Case>();
for (String h : links.keySet()) {
    Case head = byNum.get(h);
    if (head == null || head.Owner.Username != 'zomer@octopus.org.il') { System.debug('LINK skip head ' + h); continue; }
    Boolean foi = foiThreads.contains(h);
    if (foi && head.HTL_Mail_Category__c != HtlMailClassifier.C_FOI) ups.add(new Case(Id = head.Id, HTL_Mail_Category__c = HtlMailClassifier.C_FOI, RecordTypeId = reqRt));
    for (String n : links.get(h)) {
        Case c = byNum.get(n);
        if (c == null || c.ParentId != null || c.Owner.Username != 'zomer@octopus.org.il') { System.debug('LINK skip ' + n); continue; }
        Case u = new Case(Id = c.Id, ParentId = head.Id, HTL_Link_Method__c = 'thread');
        if (foi) { u.HTL_Mail_Category__c = HtlMailClassifier.C_FOI; u.RecordTypeId = reqRt; }
        if (foi || c.RecordTypeId == reqRt) u.Status = HtlEmailRouter.S_LINKED;
        ups.add(u);
    }
}
Integer ok = 0;
for (Database.SaveResult sr : Database.update(ups, false)) { if (sr.isSuccess()) ok++; else System.debug('LINK fail ' + sr.getId() + ' ' + sr.getErrors()); }
System.debug('LINK done ' + ok + '/' + ups.size());
