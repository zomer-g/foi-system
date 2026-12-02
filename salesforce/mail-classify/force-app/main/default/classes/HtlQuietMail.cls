/**
 * "עדכונים": הודעות אוטומטיות של מערכת בתי המשפט על שינוי רמת החיסיון של תיק
 * (decisionspublishing@court.gov.il, "עדכון אודות שינוי רמת החסיון של תיק").
 * הן נשמרות בסיילספורס, אבל בשקט: התיק מסווג "הודעת חיסיון", עובר ל"תולעת המשפט" ונסגר,
 * והאפליקציה לא מציגה אותן בדואר הנכנס, בהתראות ובהתראות לטלפון (רק במסך "עדכונים").
 *
 * המנתב (HtlEmailRouter) כבר מסווג כך את התיקים של foi@ ושל התמנון. אותה הודעה מגיעה גם לתיבות אחרות
 * (תולעת המשפט), שם אף אחד לא סיווג אותה: התיקים נשארו פתוחים ב"בקשת מידע". המחלקה הזו מטפלת בהן.
 * רק תיק שהמייל הזה פתח, שעוד לא סווג, ורק מבתי המשפט: אדם שכותב "שינוי רמת החיסיון" בנושא נשאר פנייה.
 */
public without sharing class HtlQuietMail {

    public static Boolean disabled = false;
    public static final Pattern SUBJECT_RX = Pattern.compile('שינוי רמת ה?חי?סיון');
    public static final Pattern SENDER_RX = Pattern.compile('(?i)@court\\.gov\\.il\\s*$');

    public static Boolean isQuiet(String fromAddr, String subject) {
        return fromAddr != null && subject != null
            && SENDER_RX.matcher(fromAddr.trim()).find() && SUBJECT_RX.matcher(subject).find();
    }

    // the router owns foi@ and התמנון; every other mailbox is handled here
    static Set<Id> routerOwners() {
        Set<Id> s = new Set<Id>{ HtlEmailRouter.htlUserId(), HtlEmailRouter.zomerUserId() };
        s.remove(null);
        return s;
    }

    // after insert on EmailMessage. Never fails the mail's own insert.
    public static void apply(List<EmailMessage> emails) {
        if (disabled) return;
        try {
            Set<Id> parentIds = new Set<Id>();
            for (EmailMessage e : emails) {
                if (e.Incoming && e.ParentId != null && e.ParentId.getSObjectType() == Case.SObjectType
                        && isQuiet(e.FromAddress, e.Subject)) parentIds.add(e.ParentId);
            }
            if (parentIds.isEmpty()) return;
            Set<Id> skip = routerOwners();
            List<Case> cases = [SELECT Id FROM Case WHERE Id IN :parentIds AND ParentId = null
                                AND HTL_Mail_Category__c = null AND IsClosed = false AND OwnerId NOT IN :skip];
            if (cases.isEmpty()) return;
            // only a case this mail opened: no earlier mail on it
            Map<Id, Integer> mails = new Map<Id, Integer>();
            for (AggregateResult r : [SELECT ParentId p, COUNT(Id) n FROM EmailMessage WHERE ParentId IN :cases GROUP BY ParentId]) {
                mails.put((Id) r.get('p'), (Integer) r.get('n'));
            }
            Map<Id, Integer> inBatch = new Map<Id, Integer>();
            for (EmailMessage e : emails) {
                if (e.ParentId != null) inBatch.put(e.ParentId, (inBatch.containsKey(e.ParentId) ? inBatch.get(e.ParentId) : 0) + 1);
            }
            // Salesforce reopens a closed case when mail comes into it in the same transaction, so (like the router)
            // the category, record type and close reason are saved now and the Status = Closed in a Queueable
            List<Case> updates = new List<Case>();
            Map<Id, String> closeLater = new Map<Id, String>();
            for (Case c : cases) {
                if (mails.get(c.Id) != inBatch.get(c.Id)) continue;
                Case u = new Case(Id = c.Id);
                HtlMailClassifier.apply(u, HtlMailClassifier.C_NOTICE);
                closeLater.put(c.Id, u.Status);
                updates.add(new Case(Id = c.Id, HTL_Mail_Category__c = u.HTL_Mail_Category__c, RecordTypeId = u.RecordTypeId,
                                     close_reason__c = u.close_reason__c));
            }
            if (updates.isEmpty()) return;
            Database.update(updates, false);
            System.enqueueJob(new HtlEmailRouter.CloseCases(closeLater));
        } catch (Exception ex) {
            System.debug(LoggingLevel.ERROR, 'HtlQuietMail: ' + ex.getMessage());
        }
    }
}
