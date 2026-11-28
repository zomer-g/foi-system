/**
 * סיווג מייל נכנס של התמנון לאחד מארבעה סוגים: בקשת מידע, פנייה לעמותה, הודעת חיסיון, ספאם.
 * הכללים נמצאים ב-Custom Metadata (HTL_Mail_Rule__mdt, "כללי סיווג מייל") ונבדקים לפי הסדר; הראשון שמתאים קובע.
 * מייל ששום כלל לא תפס: ממונה מוכר (איש קשר עם רשות) = בקשת מידע, אחרת פנייה לעמותה.
 * HtlEmailRouter קורא לזה רק כשהמייל פותח תיק של התמנון ולא קושר לאחת מהבקשות שלו.
 */
public without sharing class HtlMailClassifier {

    public static final String C_FOI = 'FOI';
    public static final String C_INQUIRY = 'Inquiry';
    public static final String C_NOTICE = 'Confidentiality_Notice';
    public static final String C_SPAM = 'Spam';

    public static final String R_SPAM = 'ספאם או דיוור';
    public static final String R_NOTICE = 'הודעת חיסיון - לידיעה';

    public class Rule {
        public String category;
        public String matchOn;
        public Pattern rx;
        public Pattern senderRx;
        public Rule(String category, String matchOn, String regex, String senderRegex) {
            this.category = category;
            this.matchOn = matchOn;
            this.rx = Pattern.compile('(?iu)' + regex);
            this.senderRx = String.isBlank(senderRegex) ? null : Pattern.compile('(?iu)' + senderRegex);
        }
    }

    @TestVisible static List<Rule> cachedRules;
    public static List<Rule> rules() {
        if (cachedRules == null) {
            cachedRules = new List<Rule>();
            for (HTL_Mail_Rule__mdt r : [SELECT Category__c, Match_On__c, Pattern__c, Sender_Pattern__c FROM HTL_Mail_Rule__mdt
                                         WHERE Active__c = true ORDER BY Sort_Order__c, DeveloperName]) {
                try {
                    cachedRules.add(new Rule(r.Category__c, r.Match_On__c, r.Pattern__c, r.Sender_Pattern__c));
                } catch (Exception e) {
                    // ביטוי שגוי בכלל אחד לא מפיל את הסיווג
                    System.debug(LoggingLevel.ERROR, 'HtlMailClassifier bad rule ' + r.Pattern__c + ': ' + e.getMessage());
                }
            }
        }
        return cachedRules;
    }

    // ממונה על חופש המידע = איש קשר שהתפקיד שלו "ממונה..." ולא סומן "אינו ממונה" (FoiCommissioner__c, משמעות הפוכה).
    // לא כל איש קשר עם רשות: בארגון יש אנשי קשר ישנים מכל מי שכתב פעם (visualping, ג'וינט, אנשים פרטיים).
    static Set<String> commissioners = new Set<String>();
    public static void preloadCommissioners(Set<String> addrs) {
        Set<String> keys = new Set<String>();
        for (String a : addrs) if (a != null) keys.add(a.toLowerCase().trim());
        keys.removeAll(commissioners);
        if (keys.isEmpty()) return;
        for (Contact c : [SELECT Email FROM Contact WHERE Email IN :keys AND Title LIKE '%ממונה%' AND FoiCommissioner__c = false]) {
            commissioners.add(c.Email.toLowerCase());
        }
    }
    public static Boolean isCommissioner(String addr) {
        return addr != null && commissioners.contains(addr.toLowerCase().trim());
    }

    // null = לא לסווג (מייל מהכתובת של התמנון עצמה, למשל עותק של בקשה שנשלחה)
    public static String classify(EmailMessage e, Boolean fromCommissioner) {
        String fromAddr = e.FromAddress == null ? '' : e.FromAddress.toLowerCase().trim();
        String subject = e.Subject == null ? '' : e.Subject;
        String body;
        for (Rule r : rules()) {
            if (r.senderRx != null && !r.senderRx.matcher(fromAddr).find()) continue;
            String text;
            if (r.matchOn == 'From') text = fromAddr;
            else if (r.matchOn == 'Subject') text = subject;
            else if (r.matchOn == 'Headers') text = e.Headers == null ? '' : e.Headers;
            else {
                if (body == null) body = HtlEmailRouter.plainBody(e);
                text = r.matchOn == 'Body' ? body : subject + '\n' + body;
            }
            if (r.rx.matcher(text).find()) return r.category;
        }
        if (fromAddr.endsWith('@octopus.org.il')) return null;
        if (HtlEmailRouter.isNoise(subject, fromAddr)) return C_SPAM;
        if (fromCommissioner == true && !HtlEmailRouter.isOurs(fromAddr)) return C_FOI;
        return C_INQUIRY;
    }

    // מה כל סוג עושה בתיק: בקשת מידע נשארת כמו שהיא; פנייה עוברת ל"פנייה כללית" ונשארת פתוחה;
    // הודעת חיסיון עוברת ל"תולעת המשפט" ונסגרת; ספאם עובר ל"פנייה כללית" ונסגר. שום דבר לא נמחק.
    public static void apply(Case c, String category) {
        if (category == null) return;
        c.HTL_Mail_Category__c = category;
        Map<String, Schema.RecordTypeInfo> rts = Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName();
        if (category == C_INQUIRY) {
            c.RecordTypeId = rts.get('generalRT').getRecordTypeId();
            c.Origin = 'Inquiries';
        } else if (category == C_NOTICE) {
            c.RecordTypeId = rts.get('TollatRT').getRecordTypeId();
            c.Status = 'Closed';
            c.close_reason__c = R_NOTICE;
        } else if (category == C_SPAM) {
            c.RecordTypeId = rts.get('generalRT').getRecordTypeId();
            c.Status = 'Closed';
            c.close_reason__c = R_SPAM;
        }
    }
}
