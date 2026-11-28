# Generates the HTL_Mail_Rule__mdt type, its rule records, the permission set and the list views.
# Run from mail-classify: python tools_build_metadata.py. To change a rule later, edit it in Setup → Custom Metadata Types
# (no deploy needed) or edit RULES here and redeploy force-app/main/default/customMetadata.
import io, os
from xml.sax.saxutils import escape as x

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'force-app', 'main', 'default')
H = '<?xml version="1.0" encoding="UTF-8"?>\n'

CATS = [('FOI', 'בקשת מידע'), ('Inquiry', 'פנייה לעמותה'), ('Confidentiality_Notice', 'הודעת חיסיון'), ('Spam', 'ספאם')]
MATCH_ON = [('From', 'כתובת השולח'), ('Subject', 'נושא'), ('Body', 'גוף המייל'), ('Subject_Or_Body', 'נושא או גוף'),
            ('Headers', 'כותרות המייל')]

# (DeveloperName, label, order, category, match on, pattern, sender pattern)
RULES = [
    ('Notice_Subject', 'הודעת חיסיון - נושא', 10, 'Confidentiality_Notice', 'Subject', r'שינוי רמת ה?חי?סיון', None),
    ('Notice_Court_Body', 'הודעת חיסיון - גוף ממערכת בתי המשפט', 11, 'Confidentiality_Notice', 'Body',
     r'ניתנה החלטה על (ה)?(חי?סיון|איסור פרסום)', r'@court\.gov\.il$'),
    ('Notice_Court_Decision_Subject', 'הודעת חיסיון - "החלטה בדבר" מבתי המשפט', 12, 'Confidentiality_Notice', 'Subject',
     r'החלטה בדבר .*(חי?סיון|דלתיים|איסור פרסום)', r'@court\.gov\.il$'),
    ('Spam_Cold_Sales', 'ספאם - שיווק קר', 20, 'Spam', 'From',
     r'@(malka-segev\.com|kaizin-agency\.com|idealdigitaltraffic\.org)$', None),
    ('Spam_Justice_Newsletters', 'ספאם - ניוזלטרים של משרד המשפטים', 22, 'Spam', 'From',
     r'^(rashut-hataagidim|idkunim-mekarkein)@justice\.gov\.il$', None),
    ('FOI_Authority', 'בקשת מידע - רשות שכותבת על חופש המידע', 30, 'FOI', 'Subject_Or_Body',
     r'חופש ה?מידע|בקשת מידע|בקשה לקבלת מידע', r'\.(gov|muni)\.il$'),
    ('Spam_Bulk_Headers', 'ספאם - כותרות דיוור או מענה אוטומטי', 40, 'Spam', 'Headers',
     r'(?m)^(List-Unsubscribe|List-Id):|^Precedence:\s*(bulk|list|junk)|^Auto-Submitted:\s*auto-', None),
    ('Spam_Automatic_Sender', 'ספאם - שולח אוטומטי', 41, 'Spam', 'From',
     r'^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|newsletter|wordpress|bounces?)\b|[-+._](no-?reply|do-?not-?reply|notifications?)@',
     None),
    ('Spam_Service_Domains', 'ספאם - שירותים ודיוור', 42, 'Spam', 'From',
     r'@([a-z0-9-]+\.)*(substack\.com|amazonaws\.com|aws\.com|email\.openai\.com|jmp\.com|ifttt\.com|base44\.com)$', None),
]


def wr(rel, s):
    p = os.path.join(BASE, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    io.open(p, 'w', encoding='utf-8', newline='\n').write(s)


def values(vals, indent='            '):
    return ''.join(f'''{indent}<value>
{indent}    <fullName>{a}</fullName>
{indent}    <default>false</default>
{indent}    <label>{l}</label>
{indent}</value>
''' for a, l in vals)


def mdt():
    d = 'objects/HTL_Mail_Rule__mdt/'
    wr(d + 'HTL_Mail_Rule__mdt.object-meta.xml', H + '''<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">
    <description>כללי סיווג למיילים נכנסים של התמנון (HtlMailClassifier). הכלל הראשון לפי סדר שמתאים קובע את סוג הפנייה. מייל שאף כלל לא תפס הוא פנייה לעמותה.</description>
    <label>כלל סיווג מייל</label>
    <pluralLabel>כללי סיווג מייל</pluralLabel>
    <visibility>Public</visibility>
</CustomObject>
''')
    for name, label, vals, desc in [('Category__c', 'סוג פנייה', CATS, 'הסוג שהמייל מקבל כשהכלל מתאים'),
                                    ('Match_On__c', 'בודק את', MATCH_ON, 'באיזה חלק של המייל מחפשים את הביטוי')]:
        wr(d + f'fields/{name}.field-meta.xml', H + f'''<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>{name}</fullName>
    <description>{desc}</description>
    <fieldManageability>SubscriberControlled</fieldManageability>
    <label>{label}</label>
    <required>true</required>
    <type>Picklist</type>
    <valueSet>
        <restricted>true</restricted>
        <valueSetDefinition>
            <sorted>false</sorted>
{values(vals)}        </valueSetDefinition>
    </valueSet>
</CustomField>
''')
    for name, label, desc, req in [
            ('Pattern__c', 'ביטוי', 'ביטוי רגולרי (Java regex), לא רגיש לאותיות גדולות/קטנות. כתובת השולח נבדקת באותיות קטנות.', 'true'),
            ('Sender_Pattern__c', 'וגם השולח', 'רשות: ביטוי שגם כתובת השולח חייבת להתאים לו', 'false')]:
        wr(d + f'fields/{name}.field-meta.xml', H + f'''<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>{name}</fullName>
    <description>{desc}</description>
    <fieldManageability>SubscriberControlled</fieldManageability>
    <label>{label}</label>
    <length>255</length>
    <required>{req}</required>
    <type>Text</type>
    <unique>false</unique>
</CustomField>
''')
    wr(d + 'fields/Sort_Order__c.field-meta.xml', H + '''<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>Sort_Order__c</fullName>
    <description>סדר הבדיקה: מספר נמוך נבדק קודם</description>
    <fieldManageability>SubscriberControlled</fieldManageability>
    <label>סדר</label>
    <precision>4</precision>
    <required>true</required>
    <scale>0</scale>
    <type>Number</type>
    <unique>false</unique>
</CustomField>
''')
    wr(d + 'fields/Active__c.field-meta.xml', H + '''<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>Active__c</fullName>
    <defaultValue>true</defaultValue>
    <fieldManageability>SubscriberControlled</fieldManageability>
    <label>פעיל</label>
    <type>Checkbox</type>
</CustomField>
''')


def val(field, v, typ):
    if v is None:
        return f'''    <values>
        <field>{field}</field>
        <value xsi:nil="true"/>
    </values>
'''
    return f'''    <values>
        <field>{field}</field>
        <value xsi:type="xsd:{typ}">{x(str(v))}</value>
    </values>
'''


def records():
    for dev, label, order, cat, on, pat, snd in RULES:
        wr(f'customMetadata/HTL_Mail_Rule.{dev}.md-meta.xml', H + '''<CustomMetadata xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
''' + f'    <label>{x(label)}</label>\n    <protected>false</protected>\n'
           + val('Active__c', 'true', 'boolean') + val('Category__c', cat, 'string') + val('Match_On__c', on, 'string')
           + val('Pattern__c', pat, 'string') + val('Sender_Pattern__c', snd, 'string') + val('Sort_Order__c', order, 'double')
           + '</CustomMetadata>\n')


def permset():
    wr('permissionsets/HTL_Mail_Classification.permissionset-meta.xml', H + '''<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">
    <description>עריכת סוג פנייה (HTL_Mail_Category__c) בתיקים</description>
    <fieldPermissions>
        <editable>true</editable>
        <field>Case.HTL_Mail_Category__c</field>
        <readable>true</readable>
    </fieldPermissions>
    <hasActivationRequired>false</hasActivationRequired>
    <label>HTL - סיווג מיילים</label>
</PermissionSet>
''')


def listviews():
    for name, cat, label, open_only in [('HTL_Octopus_Inquiries', 'Inquiry', 'פניות לעמותה - פתוחות', True),
                                        ('HTL_Octopus_Notices', 'Confidentiality_Notice', 'הודעות חיסיון', False),
                                        ('HTL_Octopus_Spam', 'Spam', 'ספאם ודיוור', False)]:
        closed = '''    <filters>
        <field>CASES.CLOSED</field>
        <operation>equals</operation>
        <value>0</value>
    </filters>
''' if open_only else ''
        wr(f'objects/Case/listViews/{name}.listView-meta.xml', H + f'''<ListView xmlns="http://soap.sforce.com/2006/04/metadata">
    <fullName>{name}</fullName>
    <columns>CASES.CASE_NUMBER</columns>
    <columns>CASES.SUBJECT</columns>
    <columns>CASES.EMAIL</columns>
    <columns>CASES.CREATED_DATE_DATE_ONLY</columns>
    <columns>CASES.STATUS</columns>
    <filterScope>Mine</filterScope>
    <filters>
        <field>HTL_Mail_Category__c</field>
        <operation>equals</operation>
        <value>{cat}</value>
    </filters>
{closed}    <label>{label}</label>
</ListView>
''')


if __name__ == '__main__':
    mdt()
    records()
    permset()
    listviews()
    print('ok')
