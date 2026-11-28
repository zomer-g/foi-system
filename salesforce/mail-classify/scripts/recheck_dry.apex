// קריאה בלבד: מה הבדיקה מחדש של "בקשת מידע" תשנה
HtlMailReclassifyBatch b = new HtlMailReclassifyBatch(true, true);
Database.QueryLocator ql = b.start(null);
List<Case> scope = new List<Case>();
Database.QueryLocatorIterator it = ql.iterator();
while (it.hasNext()) scope.add((Case) it.next());
b.execute(null, scope);
System.debug('RECHECK ' + scope.size() + ' ' + JSON.serialize(b.counts));
