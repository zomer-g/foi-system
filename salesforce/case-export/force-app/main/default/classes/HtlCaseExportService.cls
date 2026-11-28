/**
 * Collects the full correspondence of an FOI request for export (PDF / Markdown):
 * the request Case's EmailMessages plus those of its child Cases (replies linked
 * by HtlEmailRouter), ordered chronologically.
 */
public with sharing class HtlCaseExportService {

    public static final String TZ = 'Asia/Jerusalem';
    // TextBody is capped by the platform at ~128K; HtmlBody fallbacks are trimmed to the same size
    public static final Integer MAX_BODY = 131072;

    public class Header {
        public Id caseId { get; set; }
        public String caseNumber { get; set; }
        public String subject { get; set; }
        public String authority { get; set; }
        public String commissioner { get; set; }
        public String requestDate { get; set; }
        public String authorityRef { get; set; }
        public String status { get; set; }
        public String legalDeadline { get; set; }
        public Integer childCount { get; set; }
        public Integer messageCount { get; set; }
        public String generatedAt { get; set; }
        public String generatedBy { get; set; }
    }

    public class Msg {
        public Integer index { get; set; }
        public String dateText { get; set; }
        public Boolean incoming { get; set; }
        public String direction { get; set; }
        public String fromText { get; set; }
        public String toText { get; set; }
        public String ccText { get; set; }
        public String bccText { get; set; }
        public String subject { get; set; }
        public String body { get; set; }
        public String caseNumber { get; set; }
        public String docType { get; set; }
        public List<String> attachments { get; set; }
        public Boolean hasAttachments { get { return attachments != null && !attachments.isEmpty(); } }
        public String attachmentsText { get { return hasAttachments ? String.join(attachments, ', ') : ''; } }
    }

    public class Bundle {
        public Header header { get; set; }
        public List<Msg> messages { get; set; }
    }

    /** A child Case (linked reply) exports its parent request. */
    public static Id resolveRoot(Id caseId) {
        Case c = [SELECT Id, ParentId, Parent.ParentId FROM Case WHERE Id = :caseId];
        if (c.Parent != null && c.Parent.ParentId != null) {
            return c.Parent.ParentId;
        }
        return c.ParentId != null ? c.ParentId : c.Id;
    }

    public static Bundle build(Id caseId) {
        Id rootId = resolveRoot(caseId);
        Case root = [
            SELECT Id, CaseNumber, Subject, toLabel(Status), Request_d__c, Authority_Ref__c,
                   HTL_Legal_Deadline__c, HTL_Authority_Name__c, HTL_Commissioner_Name__c,
                   Account.Name, Contact.Name, Contact.Email
            FROM Case WHERE Id = :rootId
        ];
        Map<Id, Case> cases = new Map<Id, Case>([
            SELECT Id, CaseNumber, toLabel(HTL_Email_Type__c) FROM Case
            WHERE Id = :rootId OR ParentId = :rootId
        ]);

        Bundle ex = new Bundle();
        ex.header = header(root, cases.size() - 1);
        ex.messages = messages(rootId, cases);
        ex.header.messageCount = ex.messages.size();
        return ex;
    }

    static Header header(Case root, Integer childCount) {
        Header h = new Header();
        h.caseId = root.Id;
        h.caseNumber = root.CaseNumber;
        h.subject = root.Subject;
        h.authority = root.Account != null ? root.Account.Name : root.HTL_Authority_Name__c;
        if (root.Contact != null) {
            h.commissioner = root.Contact.Name + (String.isBlank(root.Contact.Email) ? '' : ' <' + root.Contact.Email + '>');
        } else {
            h.commissioner = root.HTL_Commissioner_Name__c;
        }
        h.requestDate = formatDate(root.Request_d__c);
        h.authorityRef = root.Authority_Ref__c;
        h.status = root.Status;
        h.legalDeadline = formatDate(root.HTL_Legal_Deadline__c);
        h.childCount = childCount;
        h.generatedAt = Datetime.now().format('dd/MM/yyyy HH:mm', TZ);
        h.generatedBy = UserInfo.getName();
        return h;
    }

    static List<Msg> messages(Id rootId, Map<Id, Case> cases) {
        Set<Id> caseIds = cases.keySet();
        List<EmailMessage> ems = [
            SELECT Id, ParentId, Incoming, MessageDate, CreatedDate, FromName, FromAddress,
                   ToAddress, CcAddress, BccAddress, Subject, TextBody
            FROM EmailMessage WHERE ParentId IN :caseIds
            ORDER BY MessageDate ASC NULLS LAST, CreatedDate ASC
        ];

        // HtmlBody is large: fetch it only for messages without a text body
        Set<Id> noText = new Set<Id>();
        for (EmailMessage em : ems) {
            if (String.isBlank(em.TextBody)) noText.add(em.Id);
        }
        Map<Id, String> htmlText = new Map<Id, String>();
        if (!noText.isEmpty()) {
            for (EmailMessage em : [SELECT Id, HtmlBody FROM EmailMessage WHERE Id IN :noText]) {
                htmlText.put(em.Id, htmlToText(em.HtmlBody));
            }
        }

        Map<Id, List<String>> files = attachmentNames(new Map<Id, EmailMessage>(ems).keySet());

        List<Msg> out = new List<Msg>();
        for (EmailMessage em : ems) {
            Msg m = new Msg();
            m.index = out.size() + 1;
            Datetime d = em.MessageDate != null ? em.MessageDate : em.CreatedDate;
            m.dateText = d.format('dd/MM/yyyy HH:mm', TZ);
            m.incoming = em.Incoming;
            m.direction = em.Incoming ? 'נכנס' : 'יוצא';
            m.fromText = String.isBlank(em.FromName) || em.FromName == em.FromAddress
                ? em.FromAddress : em.FromName + ' <' + em.FromAddress + '>';
            m.toText = em.ToAddress;
            m.ccText = em.CcAddress;
            m.bccText = em.BccAddress;
            m.subject = em.Subject;
            String body = String.isBlank(em.TextBody) ? htmlText.get(em.Id) : em.TextBody;
            m.body = cleanBody(body);
            Case c = cases.get(em.ParentId);
            m.caseNumber = c.CaseNumber;
            m.docType = em.ParentId == rootId ? null : c.HTL_Email_Type__c;
            m.attachments = files.containsKey(em.Id) ? files.get(em.Id) : new List<String>();
            out.add(m);
            em.TextBody = null; // release heap as we go
        }
        return out;
    }

    static Map<Id, List<String>> attachmentNames(Set<Id> emailIds) {
        Map<Id, List<String>> res = new Map<Id, List<String>>();
        if (emailIds.isEmpty()) return res;
        for (ContentDocumentLink l : [
            SELECT LinkedEntityId, ContentDocument.Title, ContentDocument.FileExtension
            FROM ContentDocumentLink WHERE LinkedEntityId IN :emailIds
        ]) {
            String name = l.ContentDocument.Title;
            String ext = l.ContentDocument.FileExtension;
            if (String.isNotBlank(ext) && !name.toLowerCase().endsWith('.' + ext.toLowerCase())) {
                name += '.' + ext;
            }
            add(res, l.LinkedEntityId, name);
        }
        for (Attachment a : [SELECT ParentId, Name FROM Attachment WHERE ParentId IN :emailIds ORDER BY CreatedDate]) {
            add(res, a.ParentId, a.Name);
        }
        return res;
    }

    static void add(Map<Id, List<String>> m, Id key, String v) {
        if (!m.containsKey(key)) m.put(key, new List<String>());
        m.get(key).add(v);
    }

    public static String htmlToText(String html) {
        if (String.isBlank(html)) return '';
        String s = html.length() > MAX_BODY * 4 ? html.left(MAX_BODY * 4) : html;
        try {
            // source line breaks carry no meaning in HTML; <br> and block ends do
            s = s.replaceAll('\\s+', ' ');
            s = s.replaceAll('(?is)<(style|script|head)[^>]*>.*?</\\1>', '');
            s = s.replaceAll('(?i)<br\\s*/?>', '\n');
            s = s.replaceAll('(?i)</(p|div|tr|li|h[1-6]|table|blockquote)>', '\n');
            s = s.replaceAll('<[^>]*>', '');
            s = s.replaceAll(' *\n *', '\n');
        } catch (Exception e) {
            // "Regex too complicated" on huge HTML: fall back to plain tag stripping
            s = s.stripHtmlTags();
        }
        s = s.unescapeHtml4().replace('\u00A0', ' ');
        return s;
    }

    static String cleanBody(String body) {
        if (body == null) return '';
        String s = body.replace('\r\n', '\n').replace('\r', '\n');
        s = s.replaceAll('[ \\t]+\n', '\n').replaceAll('\n{3,}', '\n\n').trim();
        if (s.length() > MAX_BODY) s = s.left(MAX_BODY) + '\n[...הטקסט קוצר]';
        return s;
    }

    static String formatDate(Date d) {
        return d == null ? null : Datetime.newInstance(d, Time.newInstance(12, 0, 0, 0)).format('dd/MM/yyyy');
    }

    // ---------- Markdown ----------

    public static String toMarkdown(Bundle ex) {
        Header h = ex.header;
        List<String> o = new List<String>();
        o.add('# תיעוד התכתבות - בקשה ' + h.caseNumber);
        o.add('');
        o.add('**נושא:** ' + mdInline(h.subject) + '  ');
        o.add('**רשות:** ' + mdInline(h.authority) + '  ');
        o.add('**ממונה:** ' + mdInline(h.commissioner) + '  ');
        o.add('**תאריך הבקשה:** ' + dash(h.requestDate) + '  ');
        o.add('**מספר פנייה ברשות:** ' + mdInline(h.authorityRef) + '  ');
        o.add('**סטטוס:** ' + mdInline(h.status) + '  ');
        o.add('**מועד אחרון לפי החוק:** ' + dash(h.legalDeadline) + '  ');
        o.add('**מספר הודעות:** ' + h.messageCount + ' (כולל ' + h.childCount + ' פניות מקושרות)  ');
        o.add('**הופק:** ' + h.generatedAt + ' על ידי ' + mdInline(h.generatedBy));
        o.add('');
        for (Msg m : ex.messages) {
            o.add('---');
            o.add('');
            o.add('## ' + m.index + '. ' + m.dateText + ' | ' + m.direction + (m.docType != null ? ' | ' + mdInline(m.docType) : ''));
            o.add('');
            o.add('- **מאת:** ' + mdInline(m.fromText));
            o.add('- **אל:** ' + mdInline(m.toText));
            if (String.isNotBlank(m.ccText)) o.add('- **העתק:** ' + mdInline(m.ccText));
            if (String.isNotBlank(m.bccText)) o.add('- **העתק מוסתר:** ' + mdInline(m.bccText));
            o.add('- **נושא:** ' + mdInline(m.subject));
            o.add('- **פנייה:** ' + m.caseNumber);
            if (m.hasAttachments) o.add('- **קבצים מצורפים:** ' + mdInline(m.attachmentsText));
            o.add('');
            if (String.isNotBlank(m.body)) {
                o.add(mdQuote(m.body));
                o.add('');
            }
            m.body = null; // release heap as we go
        }
        return String.join(o, '\n');
    }

    // body as a blockquote with hard line breaks; whole-string operations keep CPU low on long threads
    static String mdQuote(String body) {
        String r = body.replace('<', '&lt;').replace('>', '&gt;');
        // keep markdown from turning body lines into headings / lists / code
        r = r.replaceAll('(?m)^([ \\t]*)([#+*`|=-]|\\d+\\.)', '$1\\\\$2');
        return '> ' + r.replace('\n', '  \n> ');
    }

    static String dash(String s) { return String.isBlank(s) ? '-' : s; }

    static String mdInline(String s) {
        if (String.isBlank(s)) return '-';
        return s.replace('\n', ' ').replace('<', '&lt;').replace('>', '&gt;').replace('*', '\\*').replace('_', '\\_');
    }

    public static String fileName(Header h, String ext) {
        return 'בקשה-' + h.caseNumber + '-התכתבות.' + ext;
    }
}
