# Generates the Status Paths for the two FOI record types (see הצעת-עיצוב.md, item B).
from xml.sax.saxutils import escape

HTL = [
    ('נשלחה', ['Request_d__c', 'AccountId', 'ContactId', 'Subject_R__c'],
     'הבקשה נשלחה. לפי סעיף 7(א) הרשות צריכה להחליט תוך 30 יום מתאריך הבקשה.'),
    ('התקבל אישור קבלה', ['Receipt_d__c', 'Authority_Ref__c'],
     'לרשום את תאריך אישור הקבלה ואת מספר הפנייה ברשות.'),
    ('ארכה 7ב', ['EB_d__c'],
     'הארכה לפי סעיף 7(ב): עד 30 יום נוספים, בהודעה מנומקת.'),
    ('ארכה 7ג', ['EC_d__c'],
     'הארכה לפי סעיף 7(ג): עד 60 יום נוספים, בבקשה מורכבת או בהיקף חריג.'),
    ('צד שלישי - סעיף 13', ['ETA_d__c', 'HTL_3P_Accepted_d__c', 'ETC_d__c'],
     'המועד עוצר מיום ההודעה לצד השלישי. אם ההתנגדות נדחתה (13ב), אין למסור לפני שחלפו 45 יום מהודעת הדחייה.'),
    ('הוחלט - ממתין למסירה', ['Approve_d__c'],
     'לפי סעיף 7(ד) המידע נמסר תוך 15 יום מההחלטה.'),
    ('התקבל מידע חלקי', ['Del_d__c', 'reject_reasons__c', 'format_c__c', 'quality_c__c'],
     'לרשום את תאריך המסירה ואת עילות הדחייה של החלק שלא נמסר.'),
    ('התקבל מידע מלא', ['Del_d__c', 'format_c__c', 'quality_c__c'],
     'לרשום את תאריך המסירה ולבדוק שהמענה מתייחס לכל הפריטים.'),
    ('נדחתה', ['reject_reasons__c', 'sec10__c', 'c11_c__c'],
     'לרשום את עילות הדחייה ואת יישום סעיפים 10 ו-11.'),
    ('התראה לפני עתירה', ['Comments'], 'נשלחה התראה לפני עתירה.'),
    ('עתירה', ['Comments'], 'הוגשה עתירה.'),
    ('Closed', ['close_reason__c'], 'לבחור את סיבת הסגירה.'),
    ('קושר לבקשה', ['ParentId', 'HTL_Link_Method__c'],
     'זה מענה שקושר לבקשה. הבקשה עצמה היא תיק-האם.'),
]
REQ = [
    ('New', ['Request_d__c', 'AccountId', 'ContactId', 'Subject_R__c'],
     'הבקשה הוגשה. לפי סעיף 7(א) הרשות צריכה להחליט תוך 30 יום מתאריך הבקשה.'),
    ('Open', ['Approve_d__c', 'Del_d__c'], 'הבקשה אושרה. לפי סעיף 7(ד) המידע נמסר תוך 15 יום מההחלטה.'),
    ('Pending', ['EB_d__c', 'EC_d__c'], 'ארכה לפי סעיף 7(ב) (30 יום) או 7(ג) (60 יום נוספים).'),
    ('Escalated', ['Comments'], 'מיצוי הליכים.'),
    ('Closed', ['close_reason__c', 'Del_d__c'], 'לבחור את סיבת הסגירה.'),
]

def write(name, label, rt, steps):
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<PathAssistant xmlns="http://soap.sforce.com/2006/04/metadata">',
           '    <active>true</active>', '    <entityName>Case</entityName>',
           '    <fieldName>Status</fieldName>', f'    <masterLabel>{label}</masterLabel>']
    for value, fields, info in steps:
        out.append('    <pathAssistantSteps>')
        out += [f'        <fieldNames>{f}</fieldNames>' for f in fields]
        out.append(f'        <info>{escape("<p>" + info + "</p>")}</info>')
        out.append(f'        <picklistValueName>{value}</picklistValueName>')
        out.append('    </pathAssistantSteps>')
    out += [f'    <recordTypeName>{rt}</recordTypeName>', '</PathAssistant>', '']
    open(f'force-app/main/default/pathAssistants/{name}.pathAssistant-meta.xml', 'w', encoding='utf-8').write('\n'.join(out))

write('HTL_Request_Path', 'בקשת מידע - הצלחה', 'HTL_Request', HTL)
write('tolaatpath', 'בקשת מידע', 'requestRT', REQ)
