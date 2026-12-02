/**
 * מנתב מיילים של הצלחה (אלעד מן): מסווג כל מייל שנכנס לתיק של foi@htl.org.il,
 * מקשר מענה של רשות לבקשה המקורית ומעדכן את תאריכי סעיף 7 ואת הסטטוס.
 * כל שגיאה נבלעת: המנתב לעולם לא חוסם קליטת מייל (Email-to-Case).
 */
public without sharing class HtlEmailRouter {

    public static final String T_REQUEST = 'בקשה';
    public static final String T_RECEIPT = 'אישור קבלה';
    public static final String T_EXT_B = 'ארכה 7ב';
    public static final String T_EXT_C = 'ארכה 7ג';
    public static final String T_THIRD = 'צד שלישי';
    public static final String T_THIRD_ACCEPT = 'קבלת התנגדות צד שלישי';
    public static final String T_THIRD_REJECT = 'דחיית התנגדות 13ב';
    public static final String T_CLARIFY = 'הבהרה';
    public static final String T_DECISION = 'החלטה או מענה';
    public static final String T_REMINDER = 'תזכורת או התראה';
    public static final String T_NOISE = 'מייל מערכת';
    public static final String T_OTHER = 'אחר';
    // פנייה כללית שיצאה מהמנוע הרוחבי (HtlBulkRequestBatch): לא בקשת מידע, והנתב לא נוגע בה ובמיילים שלה
    public static final String T_OUTREACH = 'פנייה יזומה';

    public static final String S_SENT = 'נשלחה';
    public static final String S_RECEIPT = 'התקבל אישור קבלה';
    public static final String S_EXT_B = 'ארכה 7ב';
    public static final String S_EXT_C = 'ארכה 7ג';
    public static final String S_THIRD = 'צד שלישי - סעיף 13';
    public static final String S_DECIDED = 'הוחלט - ממתין למסירה';
    public static final String S_WARNING = 'התראה לפני עתירה';
    public static final String S_LINKED = 'קושר לבקשה';
    public static final String R_NOISE = 'מייל מערכת - לא רלוונטי';
    public static final String R_ADMIN = 'סגירה מנהלית - ללא פעילות';

    // סדר ההתקדמות האוטומטית. סטטוסים שהצלחה קובעת ידנית (חלקי, נדחתה, עתירה...) אינם ברשימה ולכן לא נדרסים.
    static final Map<String, Integer> RANK = new Map<String, Integer>{
        S_SENT => 1, S_RECEIPT => 2, S_EXT_B => 3, S_EXT_C => 4, S_THIRD => 5, S_DECIDED => 6
    };

    public static Boolean disabled = false;
    @TestVisible static List<String> errors = new List<String>();

    static Id cachedHtlUser;
    public static Id htlUserId() {
        if (cachedHtlUser == null) {
            List<User> u = [SELECT Id FROM User WHERE Username = 'foi@htl.org.il' LIMIT 1];
            if (!u.isEmpty()) cachedHtlUser = u[0].Id;
        }
        return cachedHtlUser;
    }

    public static Id htlRecordTypeId() {
        return Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get('HTL_Request').getRecordTypeId();
    }

    // גיא זומר (zomer@octopus.org.il) שולח בקשות מהלשונית "שליחת בקשה רוחבית" כ"בקשת מידע" רגילה.
    // אצלו המנתב רק מקשר מענים לבקשות ומעדכן תאריכים: תיבת הדואר שלו מלאה בדברים אחרים,
    // ולכן הוא לא סוגר "מיילי מערכת" ולא הופך מיילים לבקשות.
    static Id cachedZomerUser;
    public static Id zomerUserId() {
        if (cachedZomerUser == null) {
            List<User> u = [SELECT Id FROM User WHERE Username = 'zomer@octopus.org.il' LIMIT 1];
            if (!u.isEmpty()) cachedZomerUser = u[0].Id;
        }
        return cachedZomerUser;
    }

    public static Id requestRecordTypeId() {
        return Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get('requestRT').getRecordTypeId();
    }

    public static Boolean isZomerRequest(Case c, Id zomer, Id reqRt) {
        // תאריך הבקשה נקבע רק כשהבקשה נשלחת (או ידנית), ולא במייל נכנס; לכן הוא מספיק כדי לזהות בקשה,
        // גם כשהנושא לא אומר "חופש מידע" (טיוטה שנפתחה מהאפליקציה: "מודל גבהים דיגיטלי ...")
        return zomer != null && c.OwnerId == zomer && c.RecordTypeId == reqRt && c.ParentId == null
            && c.Request_d__c != null;
    }

    static Boolean isZomerAddress(String addr) {
        return addr != null && addr.toLowerCase().contains('octopus.org.il');
    }

    // ---------- סיווג ----------

    public static Boolean isOurs(String addr) {
        String a = addr == null ? '' : addr.toLowerCase();
        return a.contains('htl.org.il') || a.contains('man-barak');
    }

    public static Boolean isNoise(String subject, String fromAddr) {
        String f = fromAddr == null ? '' : fromAddr.toLowerCase();
        String s = subject == null ? '' : subject;
        if (Pattern.compile('salesforce\\.com|linkedin|inoreader|@google\\.com|accounts\\.google|substack|sfcustomeremail|amazonaws|skeelz').matcher(f).find()) return true;
        return Pattern.compile('(?i)^New case email notification|Release .* Notification|Security alert|Summary of failures for Google Apps Script|Your AWS Account').matcher(s).find();
    }

    static Boolean has(String s, String regex) {
        return Pattern.compile(regex).matcher(s).find();
    }

    public static Boolean isReplyPrefix(String subject) {
        return has(subject == null ? '' : subject, '(?i)^\\s*(re|fw|fwd|השב|הועבר)\\s*:');
    }

    public static String classify(String subject, String fromAddr) {
        String s = subject == null ? '' : subject.trim();
        if (isNoise(s, fromAddr)) return T_NOISE;
        if (isOurs(fromAddr)) {
            if (has(s, 'תזכורת|התראה')) return T_REMINDER;
            if (isReplyPrefix(s)) return T_OTHER;
            if (has(s, 'חופש (ה)?מידע|בקשה לקבלת מידע|בקשת מידע')) return T_REQUEST;
            return T_OTHER;
        }
        Boolean ext = has(s, 'ארכ|הארכ');
        if (ext && has(s, 'מנכ"?ל|מנכ״ל|ראש הרשות|ארכה נוספת|הארכה נוספת|7\\s*\\(?ג')) return T_EXT_C;
        if (ext) return T_EXT_B;
        // "הודעה על דחיית התנגדות צד ג'" (13ב) ו"קבלת ההתנגדות" נבדקות לפני ההודעה הכללית לצד שלישי
        Boolean objection = has(s, 'התנגדות');
        if ((objection && has(s, 'דחי|נדח')) || has(s, '13\\s*\\(?ב')) return T_THIRD_REJECT;
        if (objection && has(s, 'קבלת (ה)?התנגדות|קיבלה? את (ה)?התנגדות|התקבלה (ה)?התנגדות|התנגדות\\S* התקבלה')) return T_THIRD_ACCEPT;
        if (has(s, 'צד ג|צדדי ג|צד שלישי|סעיף 13')) return T_THIRD;
        if (has(s, 'הבהרה')) return T_CLARIFY;
        if (has(s, '(?i)אישור קבלת|אישור קליטת|אישור בקשה|נקלטה|התקבלה בקשת|העברה לטיפול|הועברה לטיפול|מענה אוטומטי|automatic reply|auto.?reply|out of office')) return T_RECEIPT;
        if (has(s, 'החלטה|מענה|תשובה|סיום טיפול|נספח|השלמת')) return T_DECISION;
        return T_OTHER;
    }

    // נושא גנרי ("מענה לפנייתך") והארכה מופיעה רק בגוף המייל: קוראים גם את הגוף.
    // נושא שאומר "החלטה" במפורש נשאר החלטה. גוף שמוסר מידע או מודיע על החלטה לא נחשב ארכה,
    // כי מענים כאלה מזכירים לפעמים את הארכה שקדמה להם. קובץ PDF מצורף לא נקרא.
    public static String classifyFull(EmailMessage e) {
        String cls = classify(e.Subject, e.FromAddress);
        if (isOurs(e.FromAddress) || isZomerAddress(e.FromAddress)) return cls;
        // אישור קבלה מסביר לפעמים שהרשות "רשאית להאריך": זה לא ארכה
        if (cls != T_OTHER && cls != T_DECISION) return cls;
        if (e.Subject != null && has(e.Subject, 'החלטה|סיום טיפול')) return cls;
        String body = ownText(plainBody(e)).left(2500);
        if (String.isBlank(body)) return cls;
        Boolean delivers = has(body, 'מצורף המידע|מצ"ב המידע|רצ"ב המידע|להלן המענה|להלן תשובתנו|להלן התשובה|מצ"ב מענה|רצ"ב מענה|מצורפת? החלטה|החלטת הממונה');
        if (delivers) return cls;
        // רק הודעה בפועל על הארכה ("מוארך", "אני מאריכה", "נדרשים להאריך"), לא הסבר על האפשרות להאריך
        Boolean isExt = has(body, 'מוארכ|מוארך|הוארך|הוארכה|מאריכ|מאריך|נדרשים להאריך|נאלצים להאריך|הודעה על הארכת|להודיעך על הארכת|מכתב הארכה|ארכת ממונה|הארכת ממונה');
        if (isExt) {
            if (has(body, '7\\s*\\(\\s*ג\\s*\\)|ארכה נוספת|הארכה נוספת|60 ימים|בשישים ימים|שישים ימים')) return T_EXT_C;
            return T_EXT_B;
        }
        if (cls != T_DECISION && has(body, 'פנינו לצד שלישי|הודעה לצד שלישי|זכותו? להתנגד|נמסרה הודעה לצד')) return T_THIRD;
        // נושא כללי ("עדכון בבקשה"), וגוף שאומר שהבקשה התקבלה: אישור קבלה
        if (cls == T_OTHER && has(body, RECEIPT_BODY)) return T_RECEIPT;
        return cls;
    }

    // "בקשתך התקבלה" לבדה עלולה להיות החלטה שמקבלת את הבקשה, ולכן נדרש הקשר של קליטה
    @TestVisible static final String RECEIPT_BODY = '(פנייתך|בקשתך|פנייתכם|בקשתכם)[^.\\n]{0,200}?(נקלטה|התקבלה (אצלנו|במשרד|ביחידה|במערכת|בהצלחה|ותטופל|ונמצאת בטיפול))'
        + '|התקבלה והועברה|הועברה לטיפול'
        // "מאשרים את קבלת המייל שלך" בהמשך התכתבות אינו אישור קבלה של הבקשה
        + '|(מאשרים|מאשרת?|לאשר) את קבלת (ה)?(בקשה|בקשתך|בקשתכם|פנייה|פניה|פנייתך|פנייתכם)';

    // הטקסט שהשולח כתב, בלי השרשור המצוטט שמתחתיו
    public static String ownText(String body) {
        if (body == null) return '';
        Matcher m = Pattern.compile('(?m)^\\s*(From:|מאת:|-----Original|-----הודעה מקורית|________________|On .* wrote:|בתאריך .* כתב)').matcher(body);
        return m.find() ? body.substring(0, m.start()) : body;
    }

    // מספר הסימוכין שהרשות נותנת: "סימוכין 2015-26-0481", "בקשה שמספרה 3024-25-0005", "מספר פניה 123456", "מספרנו 2335"
    public static String extractRef(String subject) {
        if (subject == null) return null;
        List<String> patterns = new List<String>{
            'סימוכין\\s*:?\\s*([0-9]{4}-[0-9]{2}-[0-9]{3,6})',
            'שמספרה\\s*:?\\s*([0-9][0-9-]{4,})',
            'מספר פני(?:י)?ה\\s*:?\\s*([0-9]{4,})',
            'מספרנו\\s*[-:]?\\s*([0-9]{3,})',
            'פנייה\\s+([0-9]{4,})',
            '([0-9]{4}-[0-9]{2}-[0-9]{3,6})'
        };
        for (String p : patterns) {
            Matcher m = Pattern.compile(p).matcher(subject);
            if (m.find()) return m.group(1);
        }
        return null;
    }

    // מספר הבקשה ברשות לרישום בבקשה בלבד: גם מספר קצר ("בקשה 233 בנושא"), שלא משמש לקישור כי מספרים קצרים חוזרים ברשויות שונות
    public static String requestRef(String subject) {
        String r = extractRef(subject);
        if (r != null || subject == null) return r;
        Matcher m = Pattern.compile('בקשה\\s+(?:מס(?:פר|\'|׳)?\\.?\\s*)?([0-9]{2,})\\s+(?:בנושא|בעניין)').matcher(subject);
        return m.find() ? m.group(1) : null;
    }

    static final Set<String> STOP = new Set<String>{
        'חוק', 'חופש', 'המידע', 'מידע', 'בקשה', 'בקשת', 'לפי', 'סימוכין', 'בעניין', 'לבקשת', 'לבקשתך', 'מענה', 'החלטה',
        'ארכת', 'הארכת', 'ממונה', 'מנכל', 'אלעד', 'עמותת', 'הצלחה', 'פניה', 'פנייה', 'פנייתך', 'בנושא', 'לקבלת', 'תשובה',
        'אישור', 'קבלת', 'השלמת', 'חלק', 'מספר', 'מספרנו', 'הנדון'
    };

    public static Set<String> tokens(String subject) {
        Set<String> out = new Set<String>();
        if (subject == null) return out;
        String s = subject.replaceAll('(?i)^((re|fw|fwd|השב|הועבר)\\s*:\\s*)+', '');
        s = s.replaceAll('[^\\p{IsHebrew}a-zA-Z0-9 ]', ' ');
        for (String w : s.split('\\s+')) {
            String t = w.trim().toLowerCase();
            if (Pattern.matches('20[12][0-9]', t)) out.add(t); // שנה מבדילה בין בקשות חוזרות (יומנים לפי רבעון)
            else if (t.length() > 2 && !STOP.contains(t) && !t.isNumeric()) out.add(stem(t));
        }
        return out;
    }

    // נרמול עברי גס: אותיות שימוש בתחילת מילה וסיומות רבים, כדי ש"יומני" ו"יומן", "השרים" ו"שרים" ייפגשו
    public static String stem(String w) {
        String s = w;
        if (s.length() > 4) s = s.replaceFirst('^(וה|שה|מה|לה|בה|ה|ו|ב|ל|מ|ש)', '');
        if (s.length() > 4) s = s.replaceFirst('(יות|ים|ות|ית)$', '');
        return s;
    }

    public static String plainBody(EmailMessage e) {
        String b = e.TextBody;
        if (String.isBlank(b) && e.HtmlBody != null) b = e.HtmlBody.replaceAll('(?i)<br\\s*/?>|</p>|</div>|</tr>', '\n').replaceAll('<[^>]+>', ' ').replace('&nbsp;', ' ');
        return b == null ? '' : b.left(6000);
    }

    public static Decimal overlap(Set<String> a, Set<String> b) {
        if (a.isEmpty() || b.isEmpty()) return 0;
        Integer hit = 0;
        for (String t : a) if (b.contains(t)) hit++;
        return Decimal.valueOf(hit) / Math.min(a.size(), b.size());
    }

    public static String domainOf(String addr) {
        if (addr == null) return null;
        Matcher m = Pattern.compile('@([A-Za-z0-9.-]+)').matcher(addr);
        if (!m.find()) return null;
        return m.group(1).toLowerCase().removeStart('mail.');
    }

    public static Set<String> addressesOf(String addrs) {
        Set<String> out = new Set<String>();
        if (addrs == null) return out;
        Matcher m = Pattern.compile('[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+').matcher(addrs);
        while (m.find()) {
            String a = m.group().toLowerCase();
            if (!isOurs(a)) out.add(a);
        }
        return out;
    }

    // משייך בקשה לרשות רק כשכתובות הנמענים מובילות לרשות אחת בדיוק
    public static void assignAuthority(Case req, EmailMessage e, Map<String, List<Contact>> commissionersByEmail) {
        Map<Id, Contact> byAccount = new Map<Id, Contact>();
        for (String a : addressesOf(e.ToAddress + ';' + e.CcAddress)) {
            if (!commissionersByEmail.containsKey(a)) continue;
            for (Contact c : commissionersByEmail.get(a)) byAccount.put(c.AccountId, c);
        }
        if (byAccount.size() != 1) return;
        Contact c = byAccount.values()[0];
        req.AccountId = c.AccountId;
        if (req.ContactId == null) req.ContactId = c.Id;
    }

    public static Set<String> domainsOf(String addrs) {
        Set<String> out = new Set<String>();
        if (addrs == null) return out;
        Matcher m = Pattern.compile('@([A-Za-z0-9.-]+)').matcher(addrs);
        while (m.find()) {
            String d = m.group(1).toLowerCase().removeStart('mail.');
            if (!isOurs('@' + d)) out.add(d);
        }
        return out;
    }

    static Boolean sameOrg(String d1, String d2) {
        if (d1 == null || d2 == null) return false;
        return d1 == d2 || d1.endsWith('.' + d2) || d2.endsWith('.' + d1);
    }

    public static Set<String> messageRefs(String headers) {
        Set<String> out = new Set<String>();
        if (headers == null) return out;
        Matcher h = Pattern.compile('(?im)^(?:In-Reply-To|References):((?:.*)(?:\\r?\\n[ \\t].*)*)').matcher(headers);
        while (h.find()) {
            Matcher id = Pattern.compile('<[^>\\s]+>').matcher(h.group(1));
            while (id.find()) out.add(id.group());
        }
        return out;
    }

    // ---------- ניתוב ----------

    public static void route(List<EmailMessage> emails) {
        if (disabled) return;
        try {
            doRoute(emails);
        } catch (Exception e) {
            System.debug(LoggingLevel.ERROR, 'HtlEmailRouter: ' + e.getMessage() + '\n' + e.getStackTraceString());
        }
    }

    class Candidate {
        Case c;
        Id owner;
        Set<String> words;
        Set<String> domains = new Set<String>();
    }

    static Candidate candidateOf(Case c, Id owner) {
        Candidate cd = new Candidate();
        cd.c = c;
        cd.owner = owner;
        cd.words = tokens(c.Subject);
        if (c.EmailMessages != null) {
            for (EmailMessage m : c.EmailMessages) {
                cd.domains.addAll(domainsOf(m.ToAddress));
                cd.domains.addAll(domainsOf(m.CcAddress));
            }
        }
        return cd;
    }

    static List<Candidate> ownedBy(List<Candidate> all, Id owner) {
        List<Candidate> out = new List<Candidate>();
        for (Candidate cd : all) if (cd.owner == owner) out.add(cd);
        return out;
    }

    static void doRoute(List<EmailMessage> emails) {
        Id htl = htlUserId();
        if (htl == null) return;
        Id rt = htlRecordTypeId();
        Id zomer = zomerUserId();
        Id reqRt = requestRecordTypeId();
        Set<Id> owners = new Set<Id>{ htl };
        if (zomer != null) owners.add(zomer);

        Set<Id> parentIds = new Set<Id>();
        for (EmailMessage e : emails) {
            if (e.ParentId != null && e.ParentId.getSObjectType() == Case.SObjectType) parentIds.add(e.ParentId);
        }
        if (parentIds.isEmpty()) return;

        Map<Id, Case> parents = new Map<Id, Case>([
            SELECT Id, OwnerId, RecordTypeId, Status, Subject, ParentId, IsClosed, close_reason__c, HTL_Email_Type__c,
                   Authority_Ref__c, Request_d__c, Receipt_d__c, EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c, CreatedDate,
                   AccountId, ContactId
            FROM Case WHERE Id IN :parentIds AND OwnerId IN :owners
        ]);
        if (parents.isEmpty()) return;

        // הממונים לפי כתובת מייל (מתעדכנים מרשימת הממונים הרשמית), לשיוך בקשה חדשה לרשות
        Set<String> recipients = new Set<String>();
        Set<String> senders = new Set<String>();
        for (EmailMessage e : emails) {
            recipients.addAll(addressesOf(e.ToAddress + ';' + e.CcAddress));
            if (e.Incoming && e.FromAddress != null) senders.add(e.FromAddress);
        }
        // ממונה מוכר שכותב לתמנון הוא מענה לבקשת מידע (HtlMailClassifier)
        HtlMailClassifier.preloadCommissioners(senders);
        Map<String, List<Contact>> commissionersByEmail = new Map<String, List<Contact>>();
        if (!recipients.isEmpty()) {
            for (Contact c : [SELECT Id, Email, AccountId FROM Contact WHERE Email IN :recipients AND AccountId != null]) {
                String k = c.Email.toLowerCase();
                if (!commissionersByEmail.containsKey(k)) commissionersByEmail.put(k, new List<Contact>());
                commissionersByEmail.get(k).add(c);
            }
        }

        // מיילים קודמים באותם תיקים: מבדילים בין מייל שפתח תיק לבין מייל בשרשור קיים
        Set<Id> thisBatch = new Map<Id, EmailMessage>(emails).keySet();
        Map<Id, Datetime> firstOther = new Map<Id, Datetime>();
        for (AggregateResult ar : [SELECT ParentId p, MIN(MessageDate) m FROM EmailMessage
                                   WHERE ParentId IN :parents.keySet() AND Id NOT IN :thisBatch GROUP BY ParentId]) {
            firstOther.put((Id) ar.get('p'), (Datetime) ar.get('m'));
        }
        // בתוך הקבוצה עצמה רק המייל המוקדם ביותר בכל תיק נחשב כפותח אותו
        Map<Id, EmailMessage> firstInBatch = new Map<Id, EmailMessage>();
        for (EmailMessage e : emails) {
            EmailMessage cur = firstInBatch.get(e.ParentId);
            if (cur == null || (e.MessageDate != null && cur.MessageDate != null && e.MessageDate < cur.MessageDate)) firstInBatch.put(e.ParentId, e);
        }

        // מועמדים לבקשה: בקשות של הצלחה מ-400 הימים שקדמו למייל המוקדם בקבוצה
        Datetime earliest = Datetime.now();
        Datetime latest = Datetime.newInstance(1990, 1, 1);
        Set<String> refs = new Set<String>();
        Set<String> headerIds = new Set<String>();
        for (EmailMessage e : emails) {
            Datetime d = e.MessageDate != null ? e.MessageDate : Datetime.now();
            if (d < earliest) earliest = d;
            if (d > latest) latest = d;
            String r = extractRef(e.Subject);
            if (r != null) refs.add(r);
            headerIds.addAll(messageRefs(e.Headers));
        }
        Date fromDate = earliest.date().addDays(-400);
        Date toDate = latest.date();

        List<Candidate> candidates = new List<Candidate>();
        Map<Id, Candidate> candById = new Map<Id, Candidate>();
        for (Case c : [SELECT Id, Subject, Status, IsClosed, close_reason__c, Authority_Ref__c, Request_d__c, Receipt_d__c,
                              EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c, ParentId,
                              (SELECT ToAddress, CcAddress FROM EmailMessages ORDER BY MessageDate LIMIT 3)
                       FROM Case
                       WHERE RecordTypeId = :rt AND ParentId = null AND HTL_Email_Type__c = :T_REQUEST
                         AND Request_d__c >= :fromDate AND Request_d__c <= :toDate]) {
            Candidate cd = candidateOf(c, htl);
            candidates.add(cd);
            candById.put(c.Id, cd);
        }
        if (zomer != null) {
            for (Case c : [SELECT Id, OwnerId, RecordTypeId, Subject, Status, IsClosed, close_reason__c, Authority_Ref__c, Request_d__c,
                                  Receipt_d__c, EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c, ParentId,
                                  (SELECT ToAddress, CcAddress FROM EmailMessages ORDER BY MessageDate LIMIT 3)
                           FROM Case
                           WHERE OwnerId = :zomer AND RecordTypeId = :reqRt AND ParentId = null
                             AND Request_d__c >= :fromDate AND Request_d__c <= :toDate]) {
                if (!isZomerRequest(c, zomer, reqRt)) continue;
                Candidate cd = candidateOf(c, zomer);
                candidates.add(cd);
                candById.put(c.Id, cd);
            }
        }

        // מספר הסימוכין מקשר רק בתוך אותו בעלים: owner|ref → בקשה
        Map<String, Id> requestByRef = new Map<String, Id>();
        if (!refs.isEmpty()) {
            for (Case c : [SELECT Id, OwnerId, RecordTypeId, Subject, Request_d__c, Authority_Ref__c, ParentId, HTL_Email_Type__c FROM Case
                           WHERE Authority_Ref__c IN :refs AND OwnerId IN :owners ORDER BY CreatedDate]) {
                Boolean anchor = c.ParentId != null || c.HTL_Email_Type__c == T_REQUEST || isZomerRequest(c, zomer, reqRt);
                String k = c.OwnerId + '|' + c.Authority_Ref__c;
                if (anchor && !requestByRef.containsKey(k)) requestByRef.put(k, c.ParentId != null ? c.ParentId : c.Id);
            }
        }

        Map<String, Id> caseByMessageId = new Map<String, Id>();
        if (!headerIds.isEmpty()) {
            for (EmailMessage m : [SELECT MessageIdentifier, ParentId, Parent.ParentId, Parent.HTL_Email_Type__c, Parent.OwnerId,
                                          Parent.RecordTypeId, Parent.Subject, Parent.Request_d__c
                                   FROM EmailMessage
                                   WHERE MessageIdentifier IN :headerIds AND Parent.OwnerId IN :owners]) {
                // רק מייל שנמצא בבקשה או במענה שכבר קושר; מענה שלא קושר אינו עוגן
                Case p = new Case(Id = m.ParentId, OwnerId = m.Parent.OwnerId, RecordTypeId = m.Parent.RecordTypeId,
                                  Subject = m.Parent.Subject, Request_d__c = m.Parent.Request_d__c);
                if (m.Parent.ParentId != null) caseByMessageId.put(m.MessageIdentifier, m.Parent.ParentId);
                else if (m.Parent.HTL_Email_Type__c == T_REQUEST || isZomerRequest(p, zomer, reqRt)) caseByMessageId.put(m.MessageIdentifier, m.ParentId);
            }
        }
        // עותק BCC של בקשה שנשלחה מסיילספורס חוזר כמייל נכנס עם אותו Message-ID
        Set<String> ownIds = new Set<String>();
        for (EmailMessage e : emails) if (e.MessageIdentifier != null && e.Incoming) ownIds.add(e.MessageIdentifier);
        Map<String, Id> sentCopyCase = new Map<String, Id>();
        if (!ownIds.isEmpty()) {
            for (EmailMessage m : [SELECT MessageIdentifier, ParentId FROM EmailMessage
                                   WHERE MessageIdentifier IN :ownIds AND Incoming = false AND Id NOT IN :thisBatch]) {
                sentCopyCase.put(m.MessageIdentifier, m.ParentId);
            }
        }

        Map<Id, Case> updates = new Map<Id, Case>();
        Map<Id, Case> requestsNeeded = new Map<Id, Case>();

        // הבקשות שעשויות להתעדכן אבל לא נמצאות בין המועמדים (למשל ישנות יותר)
        Set<Id> extraIds = new Set<Id>(requestByRef.values());
        extraIds.addAll(caseByMessageId.values());
        extraIds.addAll(sentCopyCase.values());
        for (Case p : parents.values()) if (p.ParentId != null) extraIds.add(p.ParentId);
        extraIds.removeAll(candById.keySet());
        extraIds.remove(null);
        Map<Id, Case> extra = extraIds.isEmpty() ? new Map<Id, Case>() : new Map<Id, Case>([
            SELECT Id, Subject, Status, IsClosed, close_reason__c, Authority_Ref__c, Request_d__c, Receipt_d__c,
                   EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c, ParentId, OwnerId, RecordTypeId
            FROM Case WHERE Id IN :extraIds]);

        List<EmailMessage> ordered = new List<EmailMessage>(emails);
        for (EmailMessage e : ordered) {
            Case parent = parents.get(e.ParentId);
            if (parent == null || parent.HTL_Email_Type__c == T_OUTREACH) continue;
            String cls = classifyFull(e);
            Date d = (e.MessageDate != null ? e.MessageDate : Datetime.now()).date();
            Datetime prior = firstOther.get(parent.Id);
            Boolean opensCase = (prior == null || (e.MessageDate != null && e.MessageDate <= prior))
                && firstInBatch.get(parent.Id) == e;

            if (parent.OwnerId != htl) {
                routeZomer(e, cls, d, parent, opensCase, zomer, reqRt, updates, candidates, candById, parents, extra,
                           caseByMessageId, requestByRef, sentCopyCase);
                continue;
            }
            Case pu = working(updates, parent);

            if (!opensCase) {
                // מייל בשרשור קיים: מעדכן את הבקשה שהתיק שייך לה
                if (cls == T_NOISE || cls == T_REQUEST) continue;
                Id reqId = parent.HTL_Email_Type__c == T_REQUEST && parent.ParentId == null ? parent.Id : parent.ParentId;
                if (reqId == null) continue;
                applyToRequest(working(updates, lookup(reqId, parents, candById, extra)), cls, d, requestRef(e.Subject));
                continue;
            }

            pu.HTL_Email_Type__c = cls;
            if (cls == T_NOISE) {
                pu.Status = 'Closed';
                pu.close_reason__c = R_NOISE;
                continue;
            }

            if (cls == T_REQUEST) {
                Id copyOf = e.MessageIdentifier == null ? null : sentCopyCase.get(e.MessageIdentifier);
                if (copyOf != null && copyOf != parent.Id) {
                    link(pu, copyOf, 'bcc-copy', rt);
                    continue;
                }
                // הרצה חוזרת (HtlBackfillBatch) קוראת שוב את מייל הבקשה: לא פותחים מחדש בקשה שכבר התקדמה או נסגרה
                if (parent.RecordTypeId != rt || parent.Status == null || parent.Status == 'New') pu.Status = S_SENT;
                pu.RecordTypeId = rt;
                if (pu.Request_d__c == null) pu.Request_d__c = d;
                if (pu.AccountId == null) assignAuthority(pu, e, commissionersByEmail);
                // בקשה שנפתחה עכשיו היא מועמדת למענים באותה קבוצה
                Candidate cd = new Candidate();
                cd.c = pu;
                cd.words = tokens(e.Subject);
                cd.domains.addAll(domainsOf(e.ToAddress));
                cd.domains.addAll(domainsOf(e.CcAddress));
                candidates.add(cd);
                candById.put(pu.Id, cd);
                continue;
            }

            // מענה של רשות, או המשך/תזכורת שלנו: מחפשים את הבקשה
            String method;
            Id reqId;
            for (String mid : messageRefs(e.Headers)) {
                Id hit = caseByMessageId.get(mid);
                if (hit != null && hit != parent.Id) { reqId = hit; method = 'header'; break; }
            }
            String ref = extractRef(e.Subject);
            String refKey = htl + '|' + ref;
            if (reqId == null && ref != null && requestByRef.containsKey(refKey) && requestByRef.get(refKey) != parent.Id) {
                reqId = requestByRef.get(refKey);
                method = 'reference';
            }
            if (reqId == null) {
                reqId = bySubject(e, ownedBy(candidates, htl), parent.Id);
                if (reqId != null) method = 'body';
            }
            if (reqId == null) continue; // נשאר ברשימת "מענים שלא קושרו"

            link(pu, reqId, method, rt);
            Case req = working(updates, lookup(reqId, parents, candById, extra));
            applyToRequest(req, cls, d, ref != null ? ref : requestRef(e.Subject));
            if (ref != null && !requestByRef.containsKey(refKey)) requestByRef.put(refKey, reqId);
        }

        if (updates.isEmpty()) return;

        // Salesforce פותח מחדש תיק סגור כשנכנס אליו מייל באותה טרנזקציה,
        // ולכן בטריגר הסגירה עצמה (רעש / קושר לבקשה) נדחית ל-Queueable.
        Map<Id, String> closeLater = new Map<Id, String>();
        List<Case> direct = new List<Case>();
        Map<String, Schema.SObjectField> fieldMap = Schema.SObjectType.Case.fields.getMap();
        for (Case c : updates.values()) {
            Case u = new Case(Id = c.Id);
            for (String f : c.getPopulatedFieldsAsMap().keySet()) {
                Schema.SObjectField sf = fieldMap.get(f);
                if (sf == null || !sf.getDescribe().isUpdateable()) continue;
                if (f == 'Status' && Trigger.isExecuting && isClosedStatus(c.Status)) {
                    closeLater.put(c.Id, c.Status);
                    continue;
                }
                u.put(f, c.get(f));
            }
            direct.add(u);
        }
        save(direct);
        if (!closeLater.isEmpty()) System.enqueueJob(new CloseCases(closeLater));
    }

    static Boolean isClosedStatus(String s) {
        return s == 'Closed' || s == S_LINKED;
    }

    static void save(List<Case> cases) {
        for (Database.SaveResult sr : Database.update(cases, false)) {
            if (!sr.isSuccess()) {
                errors.add(String.valueOf(sr.getErrors()));
                System.debug(LoggingLevel.ERROR, 'HtlEmailRouter update ' + sr.getId() + ': ' + sr.getErrors());
            }
        }
    }

    public class CloseCases implements Queueable {
        Map<Id, String> statusById;
        public CloseCases(Map<Id, String> statusById) { this.statusById = statusById; }
        public void execute(QueueableContext qc) {
            List<Case> cs = new List<Case>();
            for (Id id : statusById.keySet()) cs.add(new Case(Id = id, Status = statusById.get(id)));
            HtlEmailRouter.save(cs);
        }
    }

    static Case lookup(Id id, Map<Id, Case> parents, Map<Id, Candidate> candById, Map<Id, Case> extra) {
        if (candById.containsKey(id)) return candById.get(id).c;
        if (parents.containsKey(id)) return parents.get(id);
        if (extra.containsKey(id)) return extra.get(id);
        return new Case(Id = id);
    }

    // עותק עבודה יחיד לכל תיק, כדי שכמה מיילים באותה קבוצה יצטברו על אותה רשומה
    static Case working(Map<Id, Case> updates, Case src) {
        if (updates.containsKey(src.Id)) return updates.get(src.Id);
        updates.put(src.Id, src);
        return src;
    }

    // מייל בתיק של זומר. מענה שמתקשר לאחת הבקשות שלו מקושר אליה; מייל נכנס אחר שפותח תיק מסווג
    // (בקשת מידע / פנייה לעמותה / הודעת חיסיון / ספאם) לפי HtlMailClassifier.
    static void routeZomer(EmailMessage e, String cls, Date d, Case parent, Boolean opensCase, Id zomer, Id reqRt,
                           Map<Id, Case> updates, List<Candidate> candidates, Map<Id, Candidate> candById,
                           Map<Id, Case> parents, Map<Id, Case> extra,
                           Map<String, Id> caseByMessageId, Map<String, Id> requestByRef, Map<String, Id> sentCopyCase) {
        Boolean classifiable = opensCase && e.Incoming && parent.ParentId == null && parent.RecordTypeId == reqRt
            && !isZomerRequest(parent, zomer, reqRt);
        if (classifiable && isZomerAddress(e.FromAddress) && ownSystemMail(e, working(updates, parent), reqRt, sentCopyCase)) return;
        if (cls == T_NOISE || cls == T_REQUEST || cls == T_REMINDER
                || !e.Incoming || isZomerAddress(e.FromAddress) || isOurs(e.FromAddress)) {
            if (classifiable) HtlMailClassifier.apply(working(updates, parent), HtlMailClassifier.classify(e, HtlMailClassifier.isCommissioner(e.FromAddress)));
            return;
        }
        String ref = extractRef(e.Subject);

        if (!opensCase) {
            Id reqId = isZomerRequest(parent, zomer, reqRt) ? parent.Id : parent.ParentId;
            if (reqId == null) return;
            applyToZomerRequest(working(updates, lookup(reqId, parents, candById, extra)), cls, d, requestRef(e.Subject));
            return;
        }
        if (parent.ParentId != null || isZomerRequest(parent, zomer, reqRt)) return;

        String method;
        Id reqId;
        for (String mid : messageRefs(e.Headers)) {
            Id hit = caseByMessageId.get(mid);
            if (hit != null && hit != parent.Id && candById.containsKey(hit) && candById.get(hit).owner == zomer) {
                reqId = hit;
                method = 'header';
                break;
            }
        }
        String refKey = zomer + '|' + ref;
        if (reqId == null && ref != null && requestByRef.containsKey(refKey) && requestByRef.get(refKey) != parent.Id) {
            reqId = requestByRef.get(refKey);
            method = 'reference';
        }
        if (reqId == null) {
            reqId = bySubject(e, ownedBy(candidates, zomer), parent.Id);
            if (reqId != null) method = 'body';
        }
        if (reqId == null) {
            // לא קושר לבקשה: מסווגים את התיק לפי הכללים
            if (classifiable) HtlMailClassifier.apply(working(updates, parent), HtlMailClassifier.classify(e, HtlMailClassifier.isCommissioner(e.FromAddress)));
            return;
        }
        Case pu = working(updates, parent);
        if (classifiable) pu.HTL_Mail_Category__c = HtlMailClassifier.C_FOI;
        pu.HTL_Email_Type__c = cls;
        pu.ParentId = reqId;
        pu.Status = S_LINKED;
        pu.HTL_Link_Method__c = method;
        applyToZomerRequest(working(updates, lookup(reqId, parents, candById, extra)), cls, d, ref != null ? ref : requestRef(e.Subject));
        if (ref != null && !requestByRef.containsKey(refKey)) requestByRef.put(refKey, reqId);
    }

    // מייל שהמערכת עצמה שלחה וחזר לתיבה של זומר. אף אחד מהם אינו בקשת מידע חדשה:
    // עותק BCC של בקשה שנשלחה מסיילספורס (אותו Message-ID) מקושר לבקשה ונסגר;
    // הודעת תוצאה של תזמון ("תזמון "...": נשלחה (1 רשויות)") נסגרת כמייל מערכת, ומקושרת לבקשה כשהרוחבית שלחה בקשה אחת;
    // "תזמון ממתין לאישור" / "הרצת תזמון נכשלה" דורשות פעולה ולכן נשארות פתוחות כפנייה.
    @TestVisible static final String SCHEDULE_RESULT = '^תזמון ".*": ';
    @TestVisible static final String SCHEDULE_ACTION = '^(תזמון ממתין לאישור|הרצת תזמון נכשלה):';

    static Boolean ownSystemMail(EmailMessage e, Case pu, Id reqRt, Map<String, Id> sentCopyCase) {
        Id copyOf = e.MessageIdentifier == null ? null : sentCopyCase.get(e.MessageIdentifier);
        if (copyOf != null && copyOf != pu.Id) {
            pu.HTL_Email_Type__c = T_REQUEST;
            link(pu, copyOf, 'bcc-copy', reqRt);
            return true;
        }
        String s = e.Subject == null ? '' : e.Subject.trim();
        if (has(s, SCHEDULE_ACTION)) {
            pu.HTL_Email_Type__c = T_NOISE;
            HtlMailClassifier.apply(pu, HtlMailClassifier.C_INQUIRY);
            return true;
        }
        if (!has(s, SCHEDULE_RESULT)) return false;
        pu.HTL_Email_Type__c = T_NOISE;
        pu.Status = 'Closed';
        pu.close_reason__c = R_NOISE;
        Id req = scheduledRequest(plainBody(e));
        if (req != null && req != pu.Id) {
            pu.ParentId = req;
            pu.HTL_Link_Method__c = 'schedule-notice';
        }
        return true;
    }

    // הבקשה שהרוחבית שבהודעה ("הבקשה הרוחבית: https://.../a01...") שלחה, כשהיא שלחה בקשה אחת בלבד
    static Id scheduledRequest(String body) {
        Matcher m = Pattern.compile('הבקשה הרוחבית: \\S*/([a-zA-Z0-9]{15,18})\\b').matcher(body == null ? '' : body);
        if (!m.find()) return null;
        Id brId;
        try { brId = Id.valueOf(m.group(1)); } catch (Exception ex) { return null; }
        if (brId.getSObjectType() != HTL_Bulk_Request__c.SObjectType) return null;
        List<Case> cs = [SELECT Id FROM Case WHERE HTL_Bulk_Request__c = :brId AND ParentId = null LIMIT 2];
        return cs.size() == 1 ? cs[0].Id : null;
    }

    static void link(Case reply, Id requestId, String method, Id rt) {
        reply.ParentId = requestId;
        reply.RecordTypeId = rt;
        reply.Status = S_LINKED;
        reply.HTL_Link_Method__c = method;
    }

    // הרשויות כותבות נושא גנרי ("החלטה בבקשה לפי חוק חופש המידע | סימוכין ..."), והנושא האמיתי מופיע בגוף המייל.
    // לכן: בקשה לאותה רשות (לפי דומיין) שרוב מילות הנושא שלה מופיעות בנושא+גוף המענה; בתיקו - הבקשה האחרונה.
    static Id bySubject(EmailMessage e, List<Candidate> candidates, Id selfId) {
        Set<String> text = tokens((e.Subject == null ? '' : e.Subject) + ' ' + plainBody(e));
        if (text.isEmpty()) return null;
        Boolean ours = isOurs(e.FromAddress);
        Set<String> replyDomains = ours ? domainsOf(e.ToAddress) : new Set<String>{ domainOf(e.FromAddress) };
        replyDomains.remove(null);
        if (replyDomains.isEmpty()) return null;
        Date d = (e.MessageDate != null ? e.MessageDate : Datetime.now()).date();
        Decimal best = 0;
        Candidate bestCd;
        for (Candidate cd : candidates) {
            if (cd.c.Id == selfId || cd.c.Request_d__c == null || cd.c.Request_d__c > d || cd.words.size() < 2) continue;
            Boolean domainHit = false;
            for (String rd : replyDomains) for (String cdom : cd.domains) if (sameOrg(rd, cdom)) domainHit = true;
            if (!domainHit) continue;
            Integer hit = 0;
            for (String t : cd.words) if (text.contains(t)) hit++;
            Decimal sc = Decimal.valueOf(hit) / cd.words.size();
            if (sc < 0.6 || hit < 2) continue;
            if (sc > best || (sc == best && cd.c.Request_d__c > bestCd.c.Request_d__c)) { best = sc; bestCd = cd; }
        }
        return bestCd == null ? null : bestCd.c.Id;
    }

    public static void applyToRequest(Case req, String cls, Date d, String ref) {
        if (req == null) return;
        if (ref != null && String.isBlank(req.Authority_Ref__c)) req.Authority_Ref__c = ref;
        String target;
        if (cls == T_RECEIPT) {
            if (req.Receipt_d__c == null) req.Receipt_d__c = d;
            target = S_RECEIPT;
        } else if (cls == T_EXT_B) {
            if (req.EB_d__c == null) req.EB_d__c = d;
            target = S_EXT_B;
        } else if (cls == T_EXT_C) {
            if (req.EC_d__c == null) req.EC_d__c = d;
            target = S_EXT_C;
        } else if (cls == T_THIRD) {
            if (req.ETA_d__c == null) req.ETA_d__c = d;
            target = S_THIRD;
        } else if (cls == T_THIRD_ACCEPT) {
            if (req.HTL_3P_Accepted_d__c == null) req.HTL_3P_Accepted_d__c = d;
            target = S_THIRD;
        } else if (cls == T_THIRD_REJECT) {
            if (req.ETC_d__c == null) req.ETC_d__c = d;
            target = S_THIRD;
        } else if (cls == T_DECISION) {
            if (req.Approve_d__c == null) req.Approve_d__c = d;
            target = S_DECIDED;
        } else if (cls == T_REMINDER) {
            target = S_WARNING;
        }
        if (target == null) return;
        Boolean adminClosed = req.Status == 'Closed' && req.close_reason__c == R_ADMIN;
        Integer current = adminClosed ? 0 : (RANK.containsKey(req.Status) ? RANK.get(req.Status) : (req.Status == null ? 0 : 99));
        Integer next = target == S_WARNING ? 7 : RANK.get(target);
        // ארכה שמגיעה אחרי "החלטה" מעידה שהמענה היה ביניים, ולכן הארכה גוברת
        Boolean extAfterDecision = req.Status == S_DECIDED && (target == S_EXT_B || target == S_EXT_C);
        if (next > current || extAfterDecision) {
            req.Status = target;
            if (adminClosed) req.close_reason__c = null;
        }
    }

    // תאריך הבקשה שכל סוג מסמך ממלא
    public static final Map<String, String> DATE_FIELD_OF = new Map<String, String>{
        T_RECEIPT => 'Receipt_d__c', T_EXT_B => 'EB_d__c', T_EXT_C => 'EC_d__c', T_THIRD => 'ETA_d__c',
        T_THIRD_ACCEPT => 'HTL_3P_Accepted_d__c', T_THIRD_REJECT => 'ETC_d__c', T_DECISION => 'Approve_d__c'
    };

    // אחרי שהוסר תאריך שמולא בטעות: מחשבים מחדש את הסטטוס מהתאריכים שנשארו.
    // סטטוס שנקבע ידנית (חלקי, נדחתה, עתירה...) לא משתנה.
    public static void rederiveStatus(Case req, Boolean htlProcess) {
        if (!htlProcess) {
            if (req.Status == 'Pending' && req.EB_d__c == null && req.EC_d__c == null) req.Status = 'New';
            return;
        }
        if (!RANK.containsKey(req.Status)) return;
        Date latestExt = req.EC_d__c != null ? req.EC_d__c : req.EB_d__c;
        if (req.Approve_d__c != null && (latestExt == null || req.Approve_d__c >= latestExt)) req.Status = S_DECIDED;
        else if (req.EC_d__c != null) req.Status = S_EXT_C;
        else if (req.EB_d__c != null) req.Status = S_EXT_B;
        else if (req.ETA_d__c != null) req.Status = S_THIRD;
        else if (req.Receipt_d__c != null) req.Status = S_RECEIPT;
        else req.Status = S_SENT;
    }

    // בקשה של זומר: אותם תאריכים (ולכן אותו מונה זמנים), אבל הסטטוסים הם של "בקשת מידע" הרגילה.
    // ארכה מעבירה בקשה פתוחה ל"ארכה" (Pending). שאר ההחלטות על הסטטוס נשארות שלו.
    public static void applyToZomerRequest(Case req, String cls, Date d, String ref) {
        if (req == null) return;
        String status = req.Status;
        Boolean wasClosed = req.IsClosed == true;
        applyToRequest(req, cls, d, ref);
        req.Status = status;
        if (!wasClosed && (cls == T_EXT_B || cls == T_EXT_C) && (status == 'New' || status == 'Open')) req.Status = 'Pending';
    }
}