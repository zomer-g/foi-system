# Rebuilds the sections, actions and related lists of the Account and Contact layouts (see הצעה.md, 2ה and 3)
# from the originals in backup/original/layouts. The record pages show the data through htlAuthorityCard;
# these layouts drive the Edit form and the standard "View all" related-list pages.
import os, xml.etree.ElementTree as ET
NS = 'http://soap.sforce.com/2006/04/metadata'
ET.register_namespace('', NS)
q = lambda t: f'{{{NS}}}{t}'
ROOT = os.path.join(os.path.dirname(__file__), '..')
SRC = os.path.join(ROOT, 'backup', 'original', 'layouts')
DST = os.path.join(ROOT, 'force-app', 'main', 'default', 'layouts')

REQUIRED = {'Name', 'LastName'}
READONLY = {'CreatedById', 'LastModifiedById'}

LAYOUTS = {
    'Account-Account Layout': {
        'sections': [
            ('פרטי הרשות', 'TwoColumnsTopToBottom', [['Name', 'Type', 'ParentId'], ['Phone', 'Fax']]),
            ('כתובת למשלוח דואר', 'OneColumn', [['BillingAddress']]),
            ('תשלום אגרה', 'OneColumn', [['FOI_Bank_Details__c']]),
            ('מערכת', 'TwoColumnsTopToBottom', [['OwnerId', 'AccountSource'], ['CreatedById', 'LastModifiedById']]),
        ],
        'actions': ['Account.HTL_New_Request', 'Edit', 'AccountHierarchy', 'PrintableView', 'Delete'],
        'related': [
            ('RelatedCaseList', ['CASES.CASE_NUMBER', 'CASES.SUBJECT', 'CASES.STATUS', 'Request_d__c', 'HTL_Legal_Deadline__c',
                                 'HTL_Deadline_Status__c', 'OWNER_NAME', 'CASES.CREATED_DATE_DATE_ONLY'], 'CASES.CREATED_DATE_DATE_ONLY', 'Desc'),
            ('RelatedContactList', ['FULL_NAME', 'CONTACT.TITLE', 'CONTACT.EMAIL', 'CONTACT.PHONE1', 'FoiCommissioner__c'], None, None),
            ('RelatedActivityList', None, None, None),
            ('RelatedHistoryList', None, None, None),
            ('RelatedFileList', None, None, None),
        ],
    },
    'Contact-Contact Layout': {
        'sections': [
            ('ממונה / איש קשר', 'TwoColumnsTopToBottom',
             [['Name', 'AccountId', 'Title', 'FoiCommissioner__c'], ['Email', 'Phone', 'Fax']]),
            ('מייבוא 2022', 'TwoColumnsTopToBottom', [['Description'], ['MailingAddress']]),
            ('מערכת', 'TwoColumnsTopToBottom', [['OwnerId', 'LeadSource'], ['CreatedById', 'LastModifiedById']]),
        ],
        'actions': ['Edit', 'PrintableView', 'Delete'],
        'related': [
            ('RelatedCaseList', ['CASES.CASE_NUMBER', 'CASES.SUBJECT', 'CASES.STATUS', 'Request_d__c', 'HTL_Legal_Deadline__c',
                                 'HTL_Deadline_Status__c', 'OWNER_NAME', 'CASES.CREATED_DATE_DATE_ONLY'], 'CASES.CREATED_DATE_DATE_ONLY', 'Desc'),
            ('RelatedActivityList', None, None, None),
            ('RelatedHistoryList', None, None, None),
            ('RelatedFileList', None, None, None),
        ],
    },
}


def el(parent, tag, text=None):
    e = ET.SubElement(parent, q(tag))
    if text is not None:
        e.text = text
    return e


def build(name, spec):
    tree = ET.parse(os.path.join(SRC, name + '.layout-meta.xml'))
    root = tree.getroot()
    old_related = {r.find(q('relatedList')).text: r for r in root.findall(q('relatedLists'))}
    for tag in ('layoutSections', 'platformActionList', 'quickActionList', 'relatedLists', 'relatedObjects'):
        for e in root.findall(q(tag)):
            root.remove(e)

    new = []
    for label, style, columns in spec['sections']:
        s = ET.Element(q('layoutSections'))
        el(s, 'customLabel', 'true')
        el(s, 'detailHeading', 'true')
        el(s, 'editHeading', 'true')
        el(s, 'label', label)
        for col in columns:
            c = el(s, 'layoutColumns')
            for f in col:
                i = el(c, 'layoutItems')
                el(i, 'behavior', 'Required' if f in REQUIRED else 'Readonly' if f in READONLY else 'Edit')
                el(i, 'field', f)
        el(s, 'style', style)
        new.append(s)

    pa = ET.Element(q('platformActionList'))
    el(pa, 'actionListContext', 'Record')
    for n, a in enumerate(spec['actions']):
        i = el(pa, 'platformActionListItems')
        el(i, 'actionName', a)
        el(i, 'actionType', 'QuickAction' if '.' in a else 'StandardButton')
        el(i, 'sortOrder', str(n))
    new.append(pa)

    for rl, fields, sort_field, sort_order in spec['related']:
        r = ET.Element(q('relatedLists'))
        if fields is None and rl in old_related:
            fields = [f.text for f in old_related[rl].findall(q('fields'))]
        for f in fields or []:
            el(r, 'fields', f)
        el(r, 'relatedList', rl)
        if sort_field:
            el(r, 'sortField', sort_field)
            el(r, 'sortOrder', sort_order)
        new.append(r)

    # Layout elements must stay in schema order: insert after excludeButtons/headers, before showEmailCheckbox.
    children = list(root)
    anchor = next(i for i, e in enumerate(children) if e.tag == q('showEmailCheckbox'))
    head = [e for e in children[:anchor] if e.tag in (q('excludeButtons'), q('customButtons'), q('headers'))]
    rest = children[anchor:]
    for e in children:
        root.remove(e)
    for e in head + new + rest:
        root.append(e)
    ET.indent(tree, '    ')
    os.makedirs(DST, exist_ok=True)
    tree.write(os.path.join(DST, name + '.layout-meta.xml'), encoding='UTF-8', xml_declaration=True)
    print('wrote', name)


for name, spec in LAYOUTS.items():
    build(name, spec)
