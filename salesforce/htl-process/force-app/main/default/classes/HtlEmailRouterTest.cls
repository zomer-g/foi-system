@IsTest
private class HtlEmailRouterTest {

    static Id htl() { return HtlEmailRouter.htlUserId(); }

    static Case newCase(String subject) {
        Case c = new Case(Subject = subject, OwnerId = htl(), Origin = 'Request');
        insert c;
        return c;
    }

    static EmailMessage mail(Id caseId, String subject, String fromAddr, String toAddr, Boolean incoming, Datetime d, String msgId, String headers) {
        return new EmailMessage(ParentId = caseId, Subject = subject, FromAddress = fromAddr, ToAddress = toAddr,
            Incoming = incoming, MessageDate = d, MessageIdentifier = msgId, Headers = headers, Status = '0',
            TextBody = 'x');
    }

    static Case reload(Id id) {
        return [SELECT Id, Status, ParentId, RecordTypeId, HTL_Email_Type__c, HTL_Link_Method__c, Request_d__c, Receipt_d__c,
                       EB_d__c, EC_d__c, ETA_d__c, ETC_d__c, HTL_3P_Accepted_d__c, Approve_d__c, Authority_Ref__c, close_reason__c, IsClosed,
                       HTL_Legal_Deadline__c, HTL_Deadline_Status__c
                FROM Case WHERE Id = :id];
    }

    @IsTest
    static void classifiesSubjects() {
        System.assertEquals(HtlEmailRouter.T_NOISE, HtlEmailRouter.classify('New case email notification. Case number 1', 'support@salesforce.com'));
        System.assertEquals(HtlEmailRouter.T_REQUEST, HtlEmailRouter.classify('בקשת חופש מידע - יומני שרים', 'foi@htl.org.il'));
        System.assertEquals(HtlEmailRouter.T_REMINDER, HtlEmailRouter.classify('תזכורת של התראה - בקשה בנושא', 'lawyer@man-barak.com'));
        System.assertEquals(HtlEmailRouter.T_OTHER, HtlEmailRouter.classify('RE: בקשת חופש מידע', 'lawyer@man-barak.com'));
        System.assertEquals(HtlEmailRouter.T_EXT_C, HtlEmailRouter.classify('ארכת מנכ"ל: בקשה לפי חוק חופש המידע | סימוכין 2015-26-0481', 'a@justice.gov.il'));
        System.assertEquals(HtlEmailRouter.T_EXT_B, HtlEmailRouter.classify('הארכת ממונה: בקשה לפי חוק חופש המידע', 'a@justice.gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD, HtlEmailRouter.classify('הודעה לצד שלישי', 'a@gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD, HtlEmailRouter.classify('בקשה מס 0025-2024הודעה על פנייה לצדדי ג\' בהתאם לסעיף 13 לחוק חופש המידע', 'a@moc.gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD_REJECT, HtlEmailRouter.classify('הודעה על דחיית התנגדות צד ג\' 0050-2023', 'a@moc.gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD_REJECT, HtlEmailRouter.classify('הודעה לפי סעיף 13(ב) לחוק חופש המידע', 'a@gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD_ACCEPT, HtlEmailRouter.classify('הודעה על קבלת התנגדות צד ג\'', 'a@gov.il'));
        System.assertEquals(HtlEmailRouter.T_THIRD, HtlEmailRouter.classify('התנגדות צד ג\' לבקשה לקבלת מידע', 'a@gov.il'));
        System.assertEquals(HtlEmailRouter.T_CLARIFY, HtlEmailRouter.classify('הבהרה: בקשה', 'a@gov.il'));
        System.assertEquals(HtlEmailRouter.T_RECEIPT, HtlEmailRouter.classify('אישור בקשה לפי חוק חופש המידע | סימוכין 2015-26-0481', 'a@justice.gov.il'));
        System.assertEquals(HtlEmailRouter.T_DECISION, HtlEmailRouter.classify('החלטה בבקשה לפי חוק חופש המידע', 'a@justice.gov.il'));
        System.assertEquals(HtlEmailRouter.T_OTHER, HtlEmailRouter.classify('שלום', 'a@gov.il'));
        System.assertEquals('2015-26-0481', HtlEmailRouter.extractRef('ארכת ממונה | סימוכין 2015-26-0481'));
        System.assertEquals('3024-25-0005', HtlEmailRouter.extractRef('התקבלה החלטה בבקשתך שמספרה 3024-25-0005 CRM:1'));
        System.assertEquals('123456', HtlEmailRouter.extractRef('פנייתך למשרד הבריאות - מספר פניה 123456'));
        System.assertEquals(null, HtlEmailRouter.extractRef(null));
        System.assertEquals('gov.il', HtlEmailRouter.domainOf('x@mail.gov.il'));
        System.assertEquals(2, HtlEmailRouter.messageRefs('In-Reply-To: <a@x>\nReferences: <a@x>\n <b@y>\nSubject: z').size());
    }

    @IsTest
    static void fullRequestLifecycle() {
        Datetime t0 = Datetime.now().addDays(-50);
        Account auth = new Account(Name = 'משרד המשפטים - בדיקה');
        insert auth;
        Contact commissioner = new Contact(LastName = 'ממונה בדיקה', Email = 'foi@justice.gov.il', AccountId = auth.Id);
        insert commissioner;
        Case req = newCase('בקשת חופש מידע - יומני שרים לשנת 2026');
        insert mail(req.Id, 'בקשת חופש מידע - יומני שרים לשנת 2026', 'foi@htl.org.il', 'foi@justice.gov.il', true, t0, '<req1@htl>', null);
        Case withAuth = [SELECT AccountId, ContactId FROM Case WHERE Id = :req.Id];
        System.assertEquals(auth.Id, withAuth.AccountId);
        System.assertEquals(commissioner.Id, withAuth.ContactId);
        Case r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.htlRecordTypeId(), r.RecordTypeId);
        System.assertEquals(HtlEmailRouter.S_SENT, r.Status);
        System.assertEquals(t0.date(), r.Request_d__c);
        System.assertEquals(t0.date().addDays(30), r.HTL_Legal_Deadline__c);

        // אישור קבלה דרך כותרות המייל, נותן את מספר הסימוכין
        Case rc = newCase('אישור בקשה לפי חוק חופש המידע | סימוכין 2015-26-0481');
        insert mail(rc.Id, rc.Subject, 'foi@justice.gov.il', 'foi@htl.org.il', true, t0.addDays(1), '<rc@gov>', 'In-Reply-To: <req1@htl>');
        System.assertEquals(req.Id, reload(rc.Id).ParentId);
        System.assertEquals('header', reload(rc.Id).HTL_Link_Method__c);
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.S_RECEIPT, r.Status);
        System.assertEquals('2015-26-0481', r.Authority_Ref__c);

        // ארכת ממונה לפי מספר הסימוכין
        Case eb = newCase('ארכת ממונה: בקשה לפי חוק חופש המידע | סימוכין 2015-26-0481');
        insert mail(eb.Id, eb.Subject, 'foi@justice.gov.il', 'foi@htl.org.il', true, t0.addDays(29), '<eb@gov>', null);
        System.assertEquals('reference', reload(eb.Id).HTL_Link_Method__c);
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.S_EXT_B, r.Status);
        System.assertEquals(t0.date().addDays(60), r.HTL_Legal_Deadline__c);

        // ארכת ראש הרשות
        Case ec = newCase('ארכת מנכ"ל: בקשה לפי חוק חופש המידע | סימוכין 2015-26-0481');
        insert mail(ec.Id, ec.Subject, 'foi@justice.gov.il', 'foi@htl.org.il', true, t0.addDays(45), '<ec@gov>', null);
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.S_EXT_C, r.Status);
        System.assertEquals(t0.date().addDays(120), r.HTL_Legal_Deadline__c);

        // החלטה: 15 יום למסירה
        Case dc = newCase('החלטה בבקשה לפי חוק חופש המידע | סימוכין 2015-26-0481');
        insert mail(dc.Id, dc.Subject, 'foi@justice.gov.il', 'foi@htl.org.il', true, t0.addDays(48), '<dc@gov>', null);
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.S_DECIDED, r.Status);
        System.assertEquals(t0.addDays(48).date().addDays(15), r.HTL_Legal_Deadline__c); // לא t0.date()+48: מעבר שעון חורף מזיז יום

        // מייל המשך באותו תיק (שרשור תקין): אישור קבלה לא מחזיר סטטוס לאחור
        insert mail(req.Id, 'RE: בקשת חופש מידע', 'foi@justice.gov.il', 'foi@htl.org.il', true, t0.addDays(49), '<th@gov>', null);
        System.assertEquals(HtlEmailRouter.S_DECIDED, reload(req.Id).Status);
    }

    @IsTest
    static void subjectMatchThirdPartyAndReminder() {
        Datetime t0 = Datetime.now().addDays(-20);
        Case req = newCase('בקשת חופש מידע - הסדרי ניגוד עניינים של ראש העיר');
        insert mail(req.Id, req.Subject, 'foi@htl.org.il', 'foi@holon.muni.il', true, t0, '<r2@htl>', null);

        Case reply = newCase('מענה ראשוני - הסדרי ניגוד עניינים של ראש העיר - צד שלישי');
        insert mail(reply.Id, reply.Subject, 'foi@holon.muni.il', 'foi@htl.org.il', true, t0.addDays(5), '<x@holon>', null);
        System.assertEquals(req.Id, reload(reply.Id).ParentId);
        System.assertEquals('body', reload(reply.Id).HTL_Link_Method__c);
        System.assertEquals(t0.date().addDays(5), reload(req.Id).ETA_d__c);

        Case rem = newCase('תזכורת - הסדרי ניגוד עניינים של ראש העיר');
        insert mail(rem.Id, rem.Subject, 'lawyer@man-barak.com', 'foi@holon.muni.il', true, t0.addDays(15), '<rem@htl>', null);
        System.assertEquals(HtlEmailRouter.S_WARNING, reload(req.Id).Status);

        // נושא גנרי, הנושא האמיתי רק בגוף המייל
        Case req2 = newCase('בקשת חופש מידע - תמיכות בספורט בעיריית חולון 2025');
        insert mail(req2.Id, req2.Subject, 'foi@htl.org.il', 'foi@holon.muni.il', true, t0.addDays(1), '<r3@htl>', null);
        Case generic = newCase('החלטה בבקשה לפי חוק חופש המידע | סימוכין 77');
        EmailMessage gm = mail(generic.Id, generic.Subject, 'foi@holon.muni.il', 'foi@htl.org.il', true, t0.addDays(9), '<g@holon>', null);
        gm.TextBody = null;
        gm.HtmlBody = '<p>בהמשך לבקשתכם בעניין תמיכות בספורט בעיריית חולון לשנת 2025, מצורפת ההחלטה.</p>';
        insert gm;
        System.assertEquals(req2.Id, reload(generic.Id).ParentId);
        System.assertEquals(t0.date().addDays(9), reload(req2.Id).Approve_d__c);

        Case orphan = newCase('מענה לבקשה בנושא אחר לגמרי שאין לו התאמה');
        insert mail(orphan.Id, orphan.Subject, 'a@other.gov.il', 'foi@htl.org.il', true, t0.addDays(6), '<o@gov>', null);
        Case o = reload(orphan.Id);
        System.assertEquals(null, o.ParentId);
        System.assertEquals(HtlEmailRouter.T_DECISION, o.HTL_Email_Type__c);
    }

    // סעיף 13 עוצר את מונה סעיף 7 מההודעה לצד השלישי ועד שהסבב נגמר
    @IsTest
    static void thirdPartyRoundSuspendsSection7() {
        Datetime t0 = Datetime.now().addDays(-60);
        Date d0 = t0.date();
        Case req = newCase('בקשת חופש מידע - מכרזי ניקיון בנמל חיפה');
        insert mail(req.Id, req.Subject, 'foi@htl.org.il', 'foi@haifaport.co.il', true, t0, '<tp@htl>', null);

        Case n = newCase('הודעה על פנייה לצד ג\' - מכרזי ניקיון בנמל חיפה');
        insert mail(n.Id, n.Subject, 'foi@haifaport.co.il', 'foi@htl.org.il', true, t0.addDays(10), '<tpn@port>', 'In-Reply-To: <tp@htl>');
        Case r = reload(req.Id);
        System.assertEquals(d0.addDays(10), r.ETA_d__c);
        System.assertEquals(HtlEmailRouter.S_THIRD, r.Status);
        System.assertEquals(d0.addDays(30 + 21), r.HTL_Legal_Deadline__c); // אין עדיין החלטה: 21 יום

        Case a = newCase('הודעה על קבלת התנגדות צד ג\' - מכרזי ניקיון בנמל חיפה');
        insert mail(a.Id, a.Subject, 'foi@haifaport.co.il', 'foi@htl.org.il', true, t0.addDays(18), '<tpa@port>', 'In-Reply-To: <tp@htl>');
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.T_THIRD_ACCEPT, reload(a.Id).HTL_Email_Type__c, 'errors=' + HtlEmailRouter.errors);
        System.assertEquals(d0.addDays(18), r.HTL_3P_Accepted_d__c);
        System.assertEquals(d0.addDays(30 + 8), r.HTL_Legal_Deadline__c); // נעצר 8 ימים בפועל

        // הודעת דחייה לפי 13ב: נעצר עד תום 45 יום מהדחייה
        Case rj = newCase('הודעה על דחיית התנגדות צד ג\' - מכרזי ניקיון בנמל חיפה');
        insert mail(rj.Id, rj.Subject, 'foi@haifaport.co.il', 'foi@htl.org.il', true, t0.addDays(40), '<tpr@port>', 'In-Reply-To: <tp@htl>');
        r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.T_THIRD_REJECT, reload(rj.Id).HTL_Email_Type__c, 'errors=' + HtlEmailRouter.errors);
        System.assertEquals(d0.addDays(40), r.ETC_d__c);
        System.assertEquals(d0.addDays(30 + (40 + 45 - 10)), r.HTL_Legal_Deadline__c);
    }

    @IsTest
    static void deadlineFormulaEdgeCases() {
        Date d0 = Date.today().addDays(-100);
        List<Case> cs = new List<Case>{
            // הודעה לצד שלישי אחרי שהמועד כבר חלף לא מחייה אותו
            new Case(Subject = 'a', OwnerId = htl(), Request_d__c = d0, ETA_d__c = d0.addDays(40)),
            // הודעת 13ב בלי תאריך הודעה לצד השלישי: מניחים 21 יום לפניה
            new Case(Subject = 'b', OwnerId = htl(), Request_d__c = d0, ETC_d__c = d0.addDays(25)),
            // ארכה 7ב וסבב 13 עם דחייה
            new Case(Subject = 'c', OwnerId = htl(), Request_d__c = d0, EB_d__c = d0.addDays(28), ETA_d__c = d0.addDays(19), ETC_d__c = d0.addDays(59)),
            // החלטה למסור אחרי 13ב: לא לפני תום 45 יום מהדחייה
            new Case(Subject = 'd', OwnerId = htl(), Request_d__c = d0, ETA_d__c = d0.addDays(5), ETC_d__c = d0.addDays(30), Approve_d__c = d0.addDays(31))
        };
        insert cs;
        Map<String, Date> got = new Map<String, Date>();
        for (Case c : [SELECT Subject, HTL_Legal_Deadline__c FROM Case WHERE Id IN :cs]) got.put(c.Subject, c.HTL_Legal_Deadline__c);
        System.assertEquals(d0.addDays(30), got.get('a'));
        System.assertEquals(d0.addDays(30 + 66), got.get('b'));
        System.assertEquals(d0.addDays(60 + (59 + 45 - 19)), got.get('c'));
        System.assertEquals(d0.addDays(30 + 45), got.get('d'));
    }

    @IsTest
    static void noiseAndBccCopyAndAdminReopen() {
        Case n = newCase('New case email notification. Case number 00012345');
        Test.startTest();
        insert mail(n.Id, n.Subject, 'support@salesforce.com', 'foi@htl.org.il', true, Datetime.now(), '<n@sf>', null);
        Test.stopTest();
        Case nr = reload(n.Id);
        System.assert(nr.IsClosed, 'status=' + nr.Status + ' type=' + nr.HTL_Email_Type__c + ' errors=' + HtlEmailRouter.errors);
        System.assertEquals(HtlEmailRouter.R_NOISE, nr.close_reason__c);

        Case sent = newCase('בקשת חופש מידע - קול קורא');
        insert mail(sent.Id, sent.Subject, 'foi@htl.org.il', 'a@mod.gov.il', false, Datetime.now().addMinutes(-5), '<same@sf>', null);
        Case copy = newCase('בקשת חופש מידע - קול קורא');
        insert mail(copy.Id, copy.Subject, 'foi@htl.org.il', 'a@mod.gov.il', true, Datetime.now(), '<same@sf>', null);
        Case cp = reload(copy.Id);
        System.assertEquals(sent.Id, cp.ParentId);
        System.assertEquals('bcc-copy', cp.HTL_Link_Method__c);

        // בקשה שנסגרה מנהלית נפתחת מחדש כשמגיעה החלטה
        Case s = reload(sent.Id);
        s.Status = 'Closed';
        s.close_reason__c = HtlEmailRouter.R_ADMIN;
        update s;
        HtlEmailRouter.applyToRequest(s, HtlEmailRouter.T_DECISION, Date.today(), null);
        System.assertEquals(HtlEmailRouter.S_DECIDED, s.Status);
        System.assertEquals(null, s.close_reason__c);
    }

    @IsTest
    static void batchAndDeadlineJob() {
        Datetime t0 = Datetime.now().addDays(-35);
        Case req = newCase('בקשת חופש מידע - דוחות ביקורת');
        HtlEmailRouter.disabled = true;
        insert mail(req.Id, req.Subject, 'foi@htl.org.il', 'a@sviva.gov.il', true, t0, '<b1@htl>', null);
        HtlEmailRouter.disabled = false;

        Test.startTest();
        Database.executeBatch(new HtlBackfillBatch(), 20);
        Test.stopTest();
        Case r = reload(req.Id);
        System.assertEquals(HtlEmailRouter.S_SENT, r.Status);
        System.assertEquals('חלף המועד', r.HTL_Deadline_Status__c);

        System.assertEquals(1, HtlDeadlineJob.run());
        System.assertEquals(0, HtlDeadlineJob.run());
        new HtlDeadlineJob().execute(null);
    }

    // 30.10: הרצה חוזרת של HtlBackfillBatch קבעה "נשלחה" על בקשות סגורות ופתחה אותן מחדש
    @IsTest
    static void rerunDoesNotReopenClosedRequest() {
        Case req = newCase('בקשת חופש מידע - דוחות פיקוח');
        HtlEmailRouter.disabled = true;
        insert mail(req.Id, req.Subject, 'foi@htl.org.il', 'a@sviva.gov.il', true, Datetime.now().addDays(-40), '<rr1@htl>', null);
        HtlEmailRouter.disabled = false;
        HtlEmailRouter.route([SELECT Id, ParentId, Subject, FromAddress, ToAddress, CcAddress, Incoming, MessageDate, MessageIdentifier,
                                     Headers, TextBody, HtmlBody FROM EmailMessage WHERE ParentId = :req.Id]);
        System.assertEquals(HtlEmailRouter.S_SENT, reload(req.Id).Status, 'errors=' + HtlEmailRouter.errors);
        update new Case(Id = req.Id, Status = 'התקבל מידע מלא');

        Test.startTest();
        Database.executeBatch(new HtlBackfillBatch(), 20);
        Test.stopTest();
        Case r = reload(req.Id);
        System.assertEquals('התקבל מידע מלא', r.Status);
        System.assert(r.IsClosed);
    }

    @IsTest
    static void bodyRevealsExtension() {
        EmailMessage e = new EmailMessage(Subject = 'מענה לפנייתך', FromAddress = 'foi@mot.gov.il',
            TextBody = 'הרינו להודיעך כי בהתאם לסעיף 7(ב) לחוק, המועד למתן המענה הוארך ב-30 ימים נוספים.');
        System.assertEquals(HtlEmailRouter.T_EXT_B, HtlEmailRouter.classifyFull(e));
        e.TextBody = 'בהתאם לסעיף 7(ג) לחוק הוחלט על ארכה נוספת.';
        System.assertEquals(HtlEmailRouter.T_DECISION, HtlEmailRouter.classifyFull(e), 'אין פועל של הארכה בפועל');
        e.TextBody = 'ראש הרשות מאריך בזאת את המועד ב-60 ימים נוספים לפי 7(ג).';
        System.assertEquals(HtlEmailRouter.T_EXT_C, HtlEmailRouter.classifyFull(e));
        e.TextBody = 'מצ"ב עדכון.\nFrom: foi@mot.gov.il\nSubject: ארכת ממונה\nהמועד הוארך ב-30 ימים נוספים.';
        System.assertEquals(HtlEmailRouter.T_DECISION, HtlEmailRouter.classifyFull(e), 'ארכה בשרשור המצוטט אינה ארכה חדשה');
        EmailMessage rc = new EmailMessage(Subject = 'אישור קבלת פניה CRM:123', FromAddress = 'foi@education.gov.il',
            TextBody = 'המשרד יהיה רשאי להאריך תקופה זו בהתאם להוראות סעיפים 7 (ב) ו- 7 (ג) לחוק.');
        System.assertEquals(HtlEmailRouter.T_RECEIPT, HtlEmailRouter.classifyFull(rc));
        EmailMessage hm = new EmailMessage(Subject = 'עדכון', FromAddress = 'foi@mot.gov.il',
            HtmlBody = '<p>שלום רב,</p><p>אנו נדרשים להאריך את הטיפול בבקשתך ב-30 ימים נוספים.</p><div>From: x</div>');
        System.assertEquals(HtlEmailRouter.T_EXT_B, HtlEmailRouter.classifyFull(hm));
        e.TextBody = 'מצורף המידע. בהמשך להודעת הארכה לפי סעיף 7(ב).';
        System.assertEquals(HtlEmailRouter.T_DECISION, HtlEmailRouter.classifyFull(e));
        e.Subject = 'החלטה בבקשה';
        e.TextBody = 'הארכת המועד';
        System.assertEquals(HtlEmailRouter.T_DECISION, HtlEmailRouter.classifyFull(e));
    }

    @IsTest
    static void receiptReadFromBodyAndShortRequestNumber() {
        System.assertEquals(HtlEmailRouter.T_RECEIPT, HtlEmailRouter.classify('עדכון על העברה לטיפול - בקשה 233 בנושא מפות', 'foi@example.gov.il'));
        System.assertEquals('233', HtlEmailRouter.requestRef('עדכון על העברה לטיפול - בקשה 233 בנושא מפות'));
        // מספר קצר לא משמש לקישור
        System.assertEquals(null, HtlEmailRouter.extractRef('עדכון על העברה לטיפול - בקשה 233 בנושא מפות'));
        System.assertEquals('2015-26-0481', HtlEmailRouter.requestRef('החלטה | סימוכין 2015-26-0481'));
        // "בקשתך התקבלה" בלי הקשר של קליטה עשויה להיות החלטה, ולכן לא נחשבת אישור קבלה
        System.assert(!Pattern.compile(HtlEmailRouter.RECEIPT_BODY).matcher('בקשתך התקבלה במלואה ומצורפים הקבצים').find());
        System.assert(Pattern.compile(HtlEmailRouter.RECEIPT_BODY).matcher('פנייתך לקבלת מידע בנושא מפות התקבלה והועברה לטיפול הגורמים המקצועיים במשרד.').find());
        System.assert(Pattern.compile(HtlEmailRouter.RECEIPT_BODY).matcher('מאשרת את קבלת הפניה בתחום חופש המידע היום').find());
        // אישור על מייל בהמשך התכתבות אינו אישור קבלה של הבקשה
        System.assert(!Pattern.compile(HtlEmailRouter.RECEIPT_BODY).matcher('אנו מאשרים את קבלת המייל שלך מיום 10.11.2026').find());
        // אישור קבלה שממשיך ב"להלן תשובתנו" הוא מענה, לא אישור קבלה
        EmailMessage answer = new EmailMessage(Subject = 'RE: בקשת חופש מידע - נושא', FromAddress = 'foi@example.gov.il',
            TextBody = 'בקשתכם התקבלה במשרדנו והועברה לטיפול. ולהלן תשובתנו: התשלום מחולק לפי קטגוריות.');
        System.assertEquals(HtlEmailRouter.T_OTHER, HtlEmailRouter.classifyFull(answer));

        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Datetime t0 = Datetime.now().addDays(-3);
        Case req = new Case(OwnerId = zomer, RecordTypeId = HtlEmailRouter.requestRecordTypeId(), Origin = 'Request', Status = 'New',
                            Subject = 'מודל גבהים דיגיטלי לניהול סיכוני שיטפונות', Request_d__c = t0.date());
        insert req;
        insert mail(req.Id, req.Subject, 'zomer@octopus.org.il', 'foi@example.gov.il', false, t0, '<dem@octopus>', null);
        // המענה נכנס ישר לבקשה (שרשור), עם נושא כללי שהסוג שלו מופיע רק בגוף
        EmailMessage rm = mail(req.Id, 'עדכון בבקשה 233 בנושא מודל גבהים דיגיטלי', 'foi@example.gov.il', 'zomer@octopus.org.il', true, t0.addDays(1), '<dem@gov>', null);
        rm.TextBody = 'שלום רב,\nפנייתך לקבלת מידע בנושא מודל גבהים דיגיטלי התקבלה והועברה לטיפול הגורמים המקצועיים במשרד.\n'
            + 'ככלל, רשאי הממונה, תוך מתן הודעה מנומקת למבקש, על הארכת המועד למענה עד 30 יום נוספים.';
        Test.startTest();
        insert rm;
        Test.stopTest();
        Case q = reload(req.Id);
        System.assertEquals(t0.date().addDays(1), q.Receipt_d__c);
        System.assertEquals('233', q.Authority_Ref__c);
        System.assertEquals('New', q.Status);
        System.assertEquals(null, q.EB_d__c);
    }

    @IsTest
    static void zomerRepliesAreLinkedAndTheRestIsUntouched() {
        Id zomer = HtlEmailRouter.zomerUserId();
        if (zomer == null) return;
        Datetime t0 = Datetime.now().addDays(-10);
        Case req = new Case(OwnerId = zomer, RecordTypeId = HtlEmailRouter.requestRecordTypeId(), Origin = 'Request', Status = 'New',
                            Subject = 'בקשת חופש מידע - תקציב תחבורה ציבורית בפריפריה 2026', Request_d__c = t0.date());
        insert req;
        insert mail(req.Id, req.Subject, 'zomer@octopus.org.il', 'foi@mot.gov.il', false, t0, '<zr@octopus>', null);

        Id reqRt = HtlEmailRouter.requestRecordTypeId();
        Case reply = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'מענה לפנייתך');
        Case other = new Case(OwnerId = zomer, RecordTypeId = reqRt, Origin = 'Request', Status = 'New', Subject = 'Less to-do. More ta-da.');
        insert new List<Case>{ reply, other };
        EmailMessage rm = mail(reply.Id, reply.Subject, 'foi@mot.gov.il', 'zomer@octopus.org.il', true, t0.addDays(29), '<zx@mot>', null);
        rm.TextBody = 'בעניין בקשתך בנושא תקציב תחבורה ציבורית בפריפריה לשנת 2026: המועד למתן המענה הוארך ב-30 ימים נוספים לפי סעיף 7(ב).';
        Test.startTest();
        insert rm;
        insert mail(other.Id, other.Subject, 'noreply@email.openai.com', 'zomer@octopus.org.il', true, t0.addDays(29), '<o@ai>', null);
        Test.stopTest();

        Case r = [SELECT ParentId, Status, HTL_Link_Method__c, HTL_Email_Type__c, HTL_Mail_Category__c FROM Case WHERE Id = :reply.Id];
        System.assertEquals(req.Id, r.ParentId);
        System.assertEquals(HtlMailClassifier.C_FOI, r.HTL_Mail_Category__c);
        System.assertEquals(HtlEmailRouter.S_LINKED, r.Status);
        System.assertEquals(HtlEmailRouter.T_EXT_B, r.HTL_Email_Type__c);
        Case q = [SELECT Status, EB_d__c, RecordTypeId, HTL_Legal_Deadline__c FROM Case WHERE Id = :req.Id];
        System.assertEquals(t0.date().addDays(29), q.EB_d__c);
        System.assertEquals('Pending', q.Status);
        System.assertEquals(HtlEmailRouter.requestRecordTypeId(), q.RecordTypeId);
        System.assertEquals(t0.date().addDays(60), q.HTL_Legal_Deadline__c);
        // מייל שלא קשור לבקשה לא מקושר; הוא מסווג (כאן: ספאם, ונסגר)
        Case o = [SELECT ParentId, Status, HTL_Email_Type__c, HTL_Mail_Category__c, close_reason__c FROM Case WHERE Id = :other.Id];
        System.assertEquals(null, o.ParentId);
        System.assertEquals(null, o.HTL_Email_Type__c);
        System.assertEquals(HtlMailClassifier.C_SPAM, o.HTL_Mail_Category__c);
        System.assertEquals('Closed', o.Status);
        System.assertEquals(HtlMailClassifier.R_SPAM, o.close_reason__c);
    }

    @IsTest
    static void outreachCaseIsLeftAlone() {
        Id generalRt = Schema.SObjectType.Case.getRecordTypeInfosByDeveloperName().get('generalRT').getRecordTypeId();
        Case c = new Case(Subject = 'בקשה לפגישה בנושא חופש המידע', OwnerId = htl(), Origin = 'Request', RecordTypeId = generalRt,
                          Status = 'New', HTL_Email_Type__c = HtlEmailRouter.T_OUTREACH);
        insert c;
        Test.startTest();
        insert mail(c.Id, 'בקשה לפגישה בנושא חופש המידע', 'foi@htl.org.il', 'service@mapi.gov.il', false, Datetime.now(), '<o1@x>', null);
        insert mail(c.Id, 'RE: בקשה לפגישה בנושא חופש המידע', 'service@mapi.gov.il', 'foi@htl.org.il', true, Datetime.now().addMinutes(5), '<o2@x>', null);
        Test.stopTest();
        Case after = reload(c.Id);
        System.assertEquals(generalRt, after.RecordTypeId, 'not turned into an FOI request');
        System.assertEquals(HtlEmailRouter.T_OUTREACH, after.HTL_Email_Type__c);
        System.assertEquals(null, after.ParentId);
        System.assertEquals(null, after.Request_d__c, 'no request date: not an FOI request');
    }
}
