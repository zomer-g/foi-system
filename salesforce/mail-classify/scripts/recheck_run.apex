// בדיקה מחדש של "בקשת מידע" - שומר
HtlMailReclassifyBatch b = new HtlMailReclassifyBatch(false, true);
Database.QueryLocator ql = b.start(null);
List<Case> scope = new List<Case>();
Database.QueryLocatorIterator it = ql.iterator();
while (it.hasNext()) scope.add((Case) it.next());
b.execute(null, scope);
System.debug('RECHECK-RUN ' + scope.size() + ' ' + JSON.serialize(b.counts));
