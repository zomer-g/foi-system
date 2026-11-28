# Writes the Account (רשות) and Contact (ממונה) Lightning record pages (see הצעה.md, sections 2 and 3).
import os
from xml.sax.saxutils import escape
DST = os.path.join(os.path.dirname(__file__), '..', 'force-app', 'main', 'default', 'flexipages')


def props(d):
    out = ''
    for k, v in d.items():
        if isinstance(v, list):
            items = ''.join(f'\n                        <valueListItems>\n                            <value>{escape(x)}</value>\n'
                            f'                        </valueListItems>' for x in v)
            out += (f'\n                <componentInstanceProperties>\n                    <name>{k}</name>\n'
                    f'                    <valueList>{items}\n                    </valueList>\n                </componentInstanceProperties>')
        else:
            out += (f'\n                <componentInstanceProperties>\n                    <name>{k}</name>\n'
                    f'                    <value>{escape(v)}</value>\n                </componentInstanceProperties>')
    return out


def comp(name, ident, p=None):
    return (f'\n        <itemInstances>\n            <componentInstance>{props(p or {})}\n'
            f'                <componentName>{name}</componentName>\n                <identifier>{ident}</identifier>\n'
            f'            </componentInstance>\n        </itemInstances>')


def region(name, items):
    return f'\n    <flexiPageRegions>{"".join(items)}\n        <name>{name}</name>\n        <type>Region</type>\n    </flexiPageRegions>'


def page(dev, label, obj, header_actions, main, sidebar, visible=3):
    highlights = comp('force:highlightsPanel', 'highlights', {
        'actionNames': header_actions, 'collapsed': 'false', 'enableActionsConfiguration': 'true',
        'hideChatterActions': 'true', 'numVisibleActions': str(visible)})
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">'
           + region('header', [highlights]) + region('main', main) + region('sidebar', sidebar)
           + f'\n    <masterLabel>{label}</masterLabel>\n    <sobjectType>{obj}</sobjectType>\n'
           '    <template>\n        <name>flexipage:recordHomeTemplateDesktop</name>\n    </template>\n'
           '    <type>RecordPage</type>\n</FlexiPage>\n')
    os.makedirs(DST, exist_ok=True)
    with open(os.path.join(DST, dev + '.flexipage-meta.xml'), 'w', encoding='utf-8') as f:
        f.write(xml)
    print('wrote', dev)


page('HTL_Authority_Record_Page', 'רשות', 'Account',
     ['Account.HTL_New_Request', 'Edit', 'PrintableView', 'Delete'],
     [comp('c:htlAuthorityCard', 'authorityCard', {'section': 'summary'}),
      comp('c:htlAuthorityRequests', 'authorityRequests')],
     [comp('c:htlAuthorityCard', 'authorityPeople', {'section': 'people'}),
      comp('runtime_sales_activities:activityPanel', 'activity')])

page('HTL_Commissioner_Record_Page', 'ממונה / איש קשר', 'Contact',
     ['Edit', 'PrintableView', 'Delete'],
     [comp('c:htlAuthorityCard', 'commissionerCard', {'section': 'contact'}),
      comp('c:htlAuthorityRequests', 'commissionerRequests')],
     [comp('c:htlAuthorityCard', 'commissionerAuthority', {'section': 'authority'})],
     visible=2)
