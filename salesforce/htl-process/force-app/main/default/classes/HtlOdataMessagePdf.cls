// עמוד PDF של מייל אחד (EmailMessage), לצירוף כקובץ כשהמענה של הרשות נמצא בגוף ההודעה.
// מנוע ה-PDF של סיילספורס לא מטפל בכיווניות: הוא כותב כל שורה משמאל לימין לפי סדר התווים.
// לכן הטקסט נשבר לשורות מראש, וכל שורה מומרת לסדר התצוגה (עברית הפוכה, רצפי לטינית ומספרים כמו שהם).
public with sharing class HtlOdataMessagePdf {

    static final Integer WIDTH = 88;
    static final Pattern HEBREW = Pattern.compile('[\\u0590-\\u05FF]');
    // רצף שמתחיל ונגמר באות לטינית או ספרה, בלי עברית באמצע (מילים, כתובות, תאריכים, מספרי סימוכין)
    static final Pattern LTR_RUN = Pattern.compile('[A-Za-z0-9](?:[^\\u0590-\\u05FF]*[A-Za-z0-9])?');
    static final Map<String, String> MIRROR = new Map<String, String>{
        '(' => ')', ')' => '(', '<' => '>', '>' => '<', '[' => ']', ']' => '[', '{' => '}', '}' => '{'
    };

    public String subject { get; private set; }
    public String sender { get; private set; }
    public String toAddress { get; private set; }
    public String ccAddress { get; private set; }
    public String sentLabel { get; private set; }
    public List<String> lines { get; private set; }
    public Map<String, String> label { get; private set; }

    public HtlOdataMessagePdf() {
        label = new Map<String, String>();
        for (String l : new List<String>{ 'נושא', 'מאת', 'אל', 'עותק', 'תאריך' }) label.put(l, visual(l));
        lines = new List<String>();
        Id id = ApexPages.currentPage().getParameters().get('id');
        List<EmailMessage> es = [SELECT Subject, FromName, FromAddress, ToAddress, CcAddress, MessageDate, TextBody, HtmlBody
                                 FROM EmailMessage WHERE Id = :id];
        if (es.isEmpty()) return;
        EmailMessage msg = es[0];
        subject = cell(msg.Subject);
        sender = cell((String.isBlank(msg.FromName) ? '' : msg.FromName + ' ') + '<' + msg.FromAddress + '>');
        toAddress = msg.ToAddress;
        ccAddress = msg.CcAddress;
        sentLabel = msg.MessageDate == null ? '' : msg.MessageDate.format('dd/MM/yyyy HH:mm', 'Asia/Jerusalem');
        for (String l : wrap(textOf(msg), WIDTH)) lines.add(visual(l));
    }

    @TestVisible
    static String textOf(EmailMessage m) {
        if (String.isNotBlank(m.TextBody)) return m.TextBody.trim();
        if (String.isBlank(m.HtmlBody)) return '';
        // stripHtmlTags מכווץ ירידות שורה לרווח, ולכן מסמנים אותן ומחזירים אחרי הניקוי
        String h = m.HtmlBody.replaceAll('(?i)<br\\s*/?>', '[[NL]]').replaceAll('(?i)</(p|div|tr|li|h[1-6])>', '[[NL]]');
        return h.stripHtmlTags().replace('[[NL]]', '\n').replaceAll(' *\n *', '\n').replaceAll('\n{3,}', '\n\n').trim();
    }

    // תא בטבלה: שורה אחת או כמה שורות קצרות, כל אחת בסדר תצוגה
    static String cell(String s) {
        List<String> out = new List<String>();
        for (String l : wrap(s, 70)) out.add(visual(l));
        return String.join(out, '\n');
    }

    // שבירת שורות לפי רווחים; מילה ארוכה מהרוחב (קישור) נחתכת
    @TestVisible
    static List<String> wrap(String text, Integer width) {
        List<String> out = new List<String>();
        if (text == null) return out;
        for (String para : text.replace('\r\n', '\n').replace('\r', '\n').split('\n', -1)) {
            String line = '';
            for (String w : para.replace('\t', ' ').split(' ')) {
                while (w.length() > width) {
                    if (line.length() > 0) { out.add(line); line = ''; }
                    out.add(w.left(width));
                    w = w.substring(width);
                }
                if (line.length() == 0) line = w;
                else if (line.length() + 1 + w.length() <= width) line += ' ' + w;
                else { out.add(line); line = w; }
            }
            out.add(line);
        }
        return out;
    }

    // סדר תצוגה לשורה מימין לשמאל: הופכים את השורה, ורצפים לטיניים/מספריים נשארים בסדרם
    @TestVisible
    static String visual(String line) {
        if (String.isBlank(line) || !HEBREW.matcher(line).find()) return line;
        List<String> pieces = new List<String>();
        Matcher m = LTR_RUN.matcher(line);
        Integer last = 0;
        while (m.find()) {
            for (Integer i = last; i < m.start(); i++) pieces.add(line.substring(i, i + 1));
            pieces.add(m.group());
            last = m.end();
        }
        for (Integer i = last; i < line.length(); i++) pieces.add(line.substring(i, i + 1));
        List<String> out = new List<String>();
        for (Integer i = pieces.size() - 1; i >= 0; i--) {
            String p = pieces[i];
            out.add(p.length() == 1 && MIRROR.containsKey(p) ? MIRROR.get(p) : p);
        }
        return String.join(out, '');
    }
}
