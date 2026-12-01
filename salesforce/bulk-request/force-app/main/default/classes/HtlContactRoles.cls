/**
 * תפקיד איש קשר ברשות (HTL_Contact_Role__c): ממונה על חופש המידע, פניות ציבור, יחידה מקצועית וכו'.
 * איש קשר בתפקיד שאינו ממונה מסומן אוטומטית FoiCommissioner__c ("אינו ממונה על חופש המידע"), ולכן:
 * בקשות מידע לא נשלחות אליו (HtlBulkRecipients), הסנכרון החודשי של רשימת הממונים לא נוגע בו,
 * ומייל ממנו לא נחשב מענה של ממונה (HtlMailClassifier). פנייה כללית (HtlOutreach) נשלחת לפי התפקיד.
 */
public without sharing class HtlContactRoles {

    public static final String COMMISSIONER = 'ממונה על חופש המידע';
    // הממונה הקודם של הרשות (עם HTL_Commissioner_Until__c ו-HTL_Replaced_By__c): לא נמען של שום פנייה
    public static final String FORMER = 'ממונה לשעבר';
    public static final String ALL = 'all';

    public static void markNonCommissioners(List<Contact> contacts) {
        for (Contact c : contacts) {
            if (String.isNotBlank(c.HTL_Contact_Role__c) && c.HTL_Contact_Role__c != COMMISSIONER) c.FoiCommissioner__c = true;
        }
    }

    public static Set<String> roles() {
        Set<String> out = new Set<String>();
        for (Schema.PicklistEntry e : Contact.HTL_Contact_Role__c.getDescribe().getPicklistValues()) {
            if (e.isActive()) out.add(e.getValue());
        }
        return out;
    }

    /**
     * נמעני פנייה כללית: אנשי הקשר בתפקיד role, או ALL = כל אנשי הקשר הפעילים (הממונה ובעלי תפקיד, בלי ממונים לשעבר).
     * ממונה לשעבר אינו נמען בשום מקרה.
     * ממונה = תפקיד ממונה, או בלי תפקיד ולא מסומן "אינו ממונה" (כך נשמרו הממונים עד היום).
     */
    public static Map<Id, HtlBulkRecipients.Recipient> forAccounts(Set<Id> accountIds, String role) {
        Map<Id, HtlBulkRecipients.Recipient> out = new Map<Id, HtlBulkRecipients.Recipient>();
        Map<Id, Set<String>> seen = new Map<Id, Set<String>>();
        for (Contact c : [SELECT Id, AccountId, Name, Email, HTL_Contact_Role__c, FoiCommissioner__c FROM Contact
                          WHERE AccountId IN :accountIds AND Email != null ORDER BY LastModifiedDate DESC]) {
            Boolean isFoi = c.HTL_Contact_Role__c == COMMISSIONER || (c.HTL_Contact_Role__c == null && !c.FoiCommissioner__c);
            Boolean holder = c.HTL_Contact_Role__c != null && c.HTL_Contact_Role__c != COMMISSIONER && c.HTL_Contact_Role__c != FORMER;
            Boolean match = role == ALL ? (isFoi || holder) : (role == COMMISSIONER ? isFoi : (role != FORMER && c.HTL_Contact_Role__c == role));
            if (!match) continue;
            if (!out.containsKey(c.AccountId)) {
                out.put(c.AccountId, new HtlBulkRecipients.Recipient());
                seen.put(c.AccountId, new Set<String>());
            }
            String e = c.Email.trim().toLowerCase();
            if (seen.get(c.AccountId).add(e)) {
                HtlBulkRecipients.Recipient r = out.get(c.AccountId);
                if (r.contactId == null) r.contactId = c.Id;
                r.emails.add(e);
                r.names.add(c.Name);
            }
        }
        return out;
    }
}
