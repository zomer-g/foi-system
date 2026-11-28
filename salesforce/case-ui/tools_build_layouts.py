# Rebuilds the sections, related lists and actions of the two FOI Case layouts (see הצעת-עיצוב.md, section 3).
import sys, xml.etree.ElementTree as ET
NS = 'http://soap.sforce.com/2006/04/metadata'
ET.register_namespace('', NS)
q = lambda t: f'{{{NS}}}{t}'

READONLY = {'CaseNumber', 'AccountId', 'CreatedDate', 'ContactPhone', 'CreatedById', 'LastModifiedById', 'ClosedDate', 'ContactEmail',
            'HTL_Deadline_Status__c', 'HTL_Legal_Deadline__c', 'HTL_Days_Left__c', 'HTL_Link_Method__c'}
REQUIRED = {'Status', 'ContactId', 'Subject'}

def sections(htl):
    s = [
        ('הבקשה', 'TwoColumnsLeftToRight', True,
         [['Status', 'OwnerId', 'AccountId', 'ContactId', 'partner__c', 'HTL_Bulk_Request__c'],
          ['Subject_R__c', 'HTL_Period__c', 'Detail_R__c', 'Authority_Ref__c']]),
        ('מועדים לפי החוק', 'TwoColumnsTopToBottom', True,
         [['HTL_Deadline_Status__c', 'HTL_Legal_Deadline__c', 'HTL_Days_Left__c', 'Request_d__c',
           'ReMaDate__c', 'Receipt_d__c', 'Approve_d__c', 'Del_d__c'],
          ['EB_d__c', 'EC_d__c', 'ETA_d__c', 'HTL_3P_Accepted_d__c', 'ETC_d__c']]),
    ]
    # both record types: how a reply is linked to its request and classified
    s.append(('סיווג המייל', 'TwoColumnsLeftToRight', True,
              [['HTL_Email_Type__c', 'ParentId'], ['HTL_Link_Method__c', 'SuppliedEmail']]))
    s += [
        ('החלטה ותוצאה', 'TwoColumnsLeftToRight', True,
         [['close_reason__c', 'reject_reasons__c', 'sec10__c'], ['c11_c__c', 'format_c__c', 'quality_c__c']]),
        ('תוכן המייל', 'OneColumn', True,
         [['Subject', 'Description']]),
        ('הערות', 'OneColumn', True, [['Comments']]),
        ('מערכת', 'TwoColumnsTopToBottom', True,
         [['CaseNumber', 'RecordTypeId', 'Origin', 'Priority', 'ClosedDate'],
          ['CreatedDate', 'CreatedById', 'LastModifiedById', 'ContactEmail', 'ContactPhone']]),
    ]
    return s

RELATED = ['RelatedEmailMessageList', 'RelatedFileList', 'RelatedActivityList', 'RelatedHistoryList',
           'RelatedEntityHistoryList', 'RelatedCommentsList', 'RelatedContentNoteList', 'RelatedAttachmentList']
ACTIONS = ['SendEmail', 'Case.foirequest', 'Edit', 'Case.Update_Case', 'ChangeRecordType', 'CloseCase',
           'FeedItem.TextPost', 'LogACall', 'PrintableView', 'Case.HTL_Link_To_Request', 'Case.HTL_Export_PDF', 'Case.HTL_Export_MD', 'Delete']

def build(path, htl):
    tree = ET.parse(path); root = tree.getroot()
    kids = list(root)
    first_sec = next(i for i, k in enumerate(kids) if k.tag == q('layoutSections'))
    old_rl = {k.find(q('relatedList')).text: k for k in kids if k.tag == q('relatedLists')}
    for k in kids:
        if k.tag in (q('layoutSections'), q('relatedLists')):
            root.remove(k)
    new = []
    for label, style, heading, cols in sections(htl):
        sec = ET.Element(q('layoutSections'))
        ET.SubElement(sec, q('customLabel')).text = 'true'
        ET.SubElement(sec, q('detailHeading')).text = 'true' if heading else 'false'
        ET.SubElement(sec, q('editHeading')).text = 'true'
        ET.SubElement(sec, q('label')).text = label
        for col in cols:
            c = ET.SubElement(sec, q('layoutColumns'))
            for f in col:
                it = ET.SubElement(c, q('layoutItems'))
                ET.SubElement(it, q('behavior')).text = 'Required' if f in REQUIRED else 'Readonly' if f in READONLY else 'Edit'
                ET.SubElement(it, q('field')).text = f
        ET.SubElement(sec, q('style')).text = style
        new.append(sec)
    for i, sec in enumerate(new):
        root.insert(first_sec + i, sec)
    # related lists go right after the last section, in the proposed order
    pos = list(root).index(new[-1]) + 1
    for name in reversed(RELATED):
        root.insert(pos, old_rl[name])
    # Lightning action bar
    pal = root.find(q('platformActionList'))
    for it in pal.findall(q('platformActionListItems')):
        pal.remove(it)
    for i, a in enumerate(ACTIONS):
        it = ET.SubElement(pal, q('platformActionListItems'))
        ET.SubElement(it, q('actionName')).text = a
        ET.SubElement(it, q('actionType')).text = 'QuickAction' if '.' in a or a in ('SendEmail', 'LogACall') else 'StandardButton'
        ET.SubElement(it, q('sortOrder')).text = str(i)
    ET.indent(tree, space='    ')
    tree.write(path, encoding='UTF-8', xml_declaration=True)

d = 'force-app/main/default/layouts/'
build(d + 'Case-HTL Request Layout.layout-meta.xml', True)
build(d + 'Case-Request Case Layout.layout-meta.xml', False)
