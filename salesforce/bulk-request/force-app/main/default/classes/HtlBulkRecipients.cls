/**
 * לאן נשלחת בקשה לרשות: כתובות הממונה על חופש המידע של כל Account.
 * הממונה נשמר כ-Contact תחת הרשות (כך גם בסנכרון החודשי של רשימת הממונים).
 * Contact שסומן FoiCommissioner__c ("אינו ממונה") אינו נמען. אם לחלק מאנשי הקשר יש
 * תפקיד "ממונה", נשלח רק אליהם. כל ההחלטה כאן, כך שאפשר להחליף מקור בלי לגעת בשאר.
 */
public without sharing class HtlBulkRecipients {

    public class Recipient {
        @AuraEnabled public List<String> emails = new List<String>();
        @AuraEnabled public List<String> names = new List<String>();
        // הממונה הראשון: ה-Case מקושר אליו, והתבניות מציגות את שמו (HTL_Commissioner_Name__c)
        public Id contactId;
    }

    public static Map<Id, Recipient> forAccounts(Set<Id> accountIds) {
        Map<Id, List<Contact>> all = new Map<Id, List<Contact>>();
        Map<Id, List<Contact>> titled = new Map<Id, List<Contact>>();
        for (Contact c : [SELECT Id, AccountId, Name, Email, Title FROM Contact
                          WHERE AccountId IN :accountIds AND Email != null AND FoiCommissioner__c = false
                          ORDER BY LastModifiedDate DESC]) {
            add(all, c);
            if (c.Title != null && c.Title.contains('ממונה')) add(titled, c);
        }
        Map<Id, Recipient> out = new Map<Id, Recipient>();
        for (Id accId : all.keySet()) {
            List<Contact> chosen = titled.containsKey(accId) ? titled.get(accId) : all.get(accId);
            Recipient r = new Recipient();
            Set<String> seen = new Set<String>();
            for (Contact c : chosen) {
                String e = c.Email.trim().toLowerCase();
                if (seen.add(e)) {
                    if (r.contactId == null) r.contactId = c.Id;
                    r.emails.add(e);
                    r.names.add(c.Name);
                }
            }
            out.put(accId, r);
        }
        return out;
    }

    static void add(Map<Id, List<Contact>> m, Contact c) {
        if (!m.containsKey(c.AccountId)) m.put(c.AccountId, new List<Contact>());
        m.get(c.AccountId).add(c);
    }
}