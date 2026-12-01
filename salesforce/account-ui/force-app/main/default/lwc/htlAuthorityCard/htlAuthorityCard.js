import { LightningElement, api, wire } from 'lwc';
import { gql, graphql } from 'lightning/uiGraphQLApi';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';

// Commissioner = Contact whose Title mentions "ממונה" and that the monthly sync has not
// marked FoiCommissioner__c ("אינו ממונה על חופש המידע", inverted meaning).
// A contact in another role (HTL_Contact_Role__c, e.g. פניות ציבור) also has FoiCommissioner__c: it is not a former commissioner.
const COMMISSIONER = 'ממונה';
const COMMISSIONER_ROLE = 'ממונה על חופש המידע';
// the authority's previous commissioner, replaced by the commissioners list: kept, with the date and who replaced it
const FORMER_ROLE = 'ממונה לשעבר';
const ddmmyyyy = (iso) => (iso ? iso.split('-').reverse().join('.') : null);

const ACCOUNT_QUERY = gql`
    query htlAuthority($id: ID) {
        uiapi {
            query {
                Account(where: { Id: { eq: $id } }) {
                    edges {
                        node {
                            Id
                            Name { value }
                            Type { value displayValue }
                            Phone { value }
                            Fax { value }
                            BillingStreet { value }
                            BillingCity { value }
                            BillingPostalCode { value }
                            FOI_Bank_Details__c { value }
                            Parent { Id Name { value } FOI_Bank_Details__c { value } }
                            Contacts(first: 100) {
                                edges {
                                    node {
                                        Id
                                        Name { value }
                                        Title { value }
                                        Email { value }
                                        Phone { value }
                                        Fax { value }
                                        FoiCommissioner__c { value }
                                        HTL_Contact_Role__c { value }
                                        HTL_Commissioner_Until__c { value }
                                        HTL_Replaced_By__r { Name { value } }
                                    }
                                }
                            }
                            ChildAccounts(first: 200, orderBy: { Name: { order: ASC } }) {
                                totalCount
                                edges { node { Id Name { value } Type { value } } }
                            }
                        }
                    }
                }
            }
        }
    }
`;

const CONTACT_QUERY = gql`
    query htlCommissioner($id: ID) {
        uiapi {
            query {
                Contact(where: { Id: { eq: $id } }) {
                    edges {
                        node {
                            Id
                            Name { value }
                            Title { value }
                            Email { value }
                            Phone { value }
                            Fax { value }
                            FoiCommissioner__c { value }
                            HTL_Contact_Role__c { value }
                            HTL_Commissioner_Until__c { value }
                            HTL_Replaced_By__r { Name { value } }
                            Account {
                                Id
                                Name { value }
                                Type { value displayValue }
                                Phone { value }
                                Fax { value }
                                BillingStreet { value }
                                BillingCity { value }
                                BillingPostalCode { value }
                                FOI_Bank_Details__c { value }
                                Parent { Id Name { value } FOI_Bank_Details__c { value } }
                            }
                        }
                    }
                }
            }
        }
    }
`;

const ENTITIES = { '&#39;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&amp;': '&' };
const v = (f) => {
    const s = f && f.value;
    return typeof s === 'string' ? s.replace(/&#39;|&quot;|&lt;|&gt;|&amp;/g, (m) => ENTITIES[m]).trim() : s;
};
const link = (id) => (id ? '/' + id : null);

function person(n) {
    const title = v(n.Title);
    const role = n.HTL_Contact_Role__c ? v(n.HTL_Contact_Role__c) : null;
    const otherRole = !!role && role !== COMMISSIONER_ROLE && role !== FORMER_ROLE;
    const retired = role === FORMER_ROLE || (!otherRole && (n.FoiCommissioner__c ? n.FoiCommissioner__c.value === true : false));
    const until = n.HTL_Commissioner_Until__c ? ddmmyyyy(v(n.HTL_Commissioner_Until__c)) : null;
    const replacedBy = n.HTL_Replaced_By__r && n.HTL_Replaced_By__r.Name ? v(n.HTL_Replaced_By__r.Name) : null;
    const email = v(n.Email);
    return {
        id: n.Id,
        url: link(n.Id),
        name: v(n.Name),
        title,
        email,
        mailto: email ? 'mailto:' + email : null,
        phone: v(n.Phone),
        fax: v(n.Fax),
        retired,
        retiredLabel: until ? 'קודם, עד ' + until : 'קודם',
        replacedBy: retired ? replacedBy : null,
        role: otherRole ? role : null,
        active: role === COMMISSIONER_ROLE || (!otherRole && !retired && !!title && title.includes(COMMISSIONER)),
        rowClass: retired ? 'person person_retired' : 'person'
    };
}

function authority(n) {
    if (!n) return null;
    const address = [v(n.BillingStreet), v(n.BillingCity), v(n.BillingPostalCode)].filter(Boolean).join(', ');
    const ownBank = v(n.FOI_Bank_Details__c);
    const parentBank = n.Parent ? v(n.Parent.FOI_Bank_Details__c) : null;
    return {
        id: n.Id,
        url: link(n.Id),
        name: v(n.Name),
        type: n.Type ? n.Type.displayValue || n.Type.value : null,
        phone: v(n.Phone),
        fax: v(n.Fax),
        address,
        bank: ownBank || parentBank,
        bankFromParent: !ownBank && !!parentBank,
        parentName: n.Parent ? v(n.Parent.Name) : null,
        parentUrl: n.Parent ? link(n.Parent.Id) : null
    };
}

export default class HtlAuthorityCard extends LightningElement {
    @api recordId;
    @api objectApiName;
    @api section = 'summary';

    auth;
    contact;
    contacts = [];
    children = [];
    childCount = 0;
    error;
    loaded = false;

    get isContactPage() {
        return this.objectApiName === 'Contact';
    }
    get query() {
        return this.isContactPage ? CONTACT_QUERY : ACCOUNT_QUERY;
    }
    get variables() {
        return { id: this.recordId };
    }

    @wire(graphql, { query: '$query', variables: '$variables' })
    wired({ data, errors }) {
        if (errors) {
            this.error = errors.map((e) => e.message).join('; ');
            return;
        }
        if (!data) return;
        this.error = null;
        const q = data.uiapi.query;
        if (this.isContactPage) {
            const n = q.Contact.edges.length ? q.Contact.edges[0].node : null;
            this.contact = n ? person(n) : null;
            this.auth = n ? authority(n.Account) : null;
        } else {
            const n = q.Account.edges.length ? q.Account.edges[0].node : null;
            this.auth = authority(n);
            const people = n ? n.Contacts.edges.map((e) => person(e.node)) : [];
            // active commissioners first, then other current contacts, then retired ones
            const rank = (p) => (p.active ? 0 : p.retired ? 2 : 1);
            this.contacts = people.sort((a, b) => rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '', 'he'));
            this.children = n
                ? n.ChildAccounts.edges.map((e) => ({ id: e.node.Id, url: link(e.node.Id), name: v(e.node.Name), type: v(e.node.Type) }))
                : [];
            this.childCount = n ? n.ChildAccounts.totalCount || this.children.length : 0;
        }
        this.loaded = true;
    }

    // ---- sections
    get isSummary() {
        return this.loaded && this.section === 'summary' && !!this.auth;
    }
    get isPeople() {
        return this.loaded && this.section === 'people' && (this.contacts.length > 0 || this.children.length > 0);
    }
    get isContact() {
        return this.loaded && this.section === 'contact' && !!this.contact;
    }
    get isAuthority() {
        return this.loaded && this.section === 'authority' && !!this.auth;
    }

    // ---- summary
    get commissioners() {
        return this.contacts.filter((p) => p.active);
    }
    get hasCommissioner() {
        return this.commissioners.length > 0;
    }
    get commissionerTitle() {
        return this.commissioners.length > 1 ? 'ממונים על חופש המידע' : 'ממונה על חופש המידע';
    }
    // authority phone/fax only when they add something beyond the commissioner's own
    get authPhone() {
        const a = this.auth;
        return a && a.phone && !this.commissioners.some((p) => p.phone === a.phone) ? a.phone : null;
    }
    get authFax() {
        const a = this.auth;
        return a && a.fax && !this.commissioners.some((p) => p.fax === a.fax) ? a.fax : null;
    }
    get hasAuthLines() {
        return !!(this.authPhone || this.authFax);
    }

    // ---- people
    get peopleTitle() {
        return `אנשי קשר (${this.contacts.length})`;
    }
    get hasContacts() {
        return this.contacts.length > 0;
    }
    get hasChildren() {
        return this.children.length > 0;
    }
    get childTitle() {
        return `רשויות בנות (${this.childCount})`;
    }

    // ---- contact
    get contactBadge() {
        if (!this.contact) return null;
        if (this.contact.active) return { label: 'ממונה פעיל', cls: 'badge badge_ok' };
        if (this.contact.retired) {
            const label = this.contact.retiredLabel === 'קודם' ? 'לא ממונה עוד' : 'לא ממונה עוד (' + this.contact.retiredLabel.replace('קודם, ', '') + ')';
            return { label: this.contact.replacedBy ? label + ' · הוחלף על ידי ' + this.contact.replacedBy : label, cls: 'badge badge_off' };
        }
        if (this.contact.role) return { label: this.contact.role, cls: 'badge' };
        return null;
    }

    // ---- copy
    async handleCopy(event) {
        const text = event.currentTarget.dataset.text;
        if (!text) return;
        let ok = true;
        try {
            await navigator.clipboard.writeText(text);
        } catch (e) {
            ok = false;
        }
        this.dispatchEvent(
            new ShowToastEvent({
                title: ok ? 'הועתק' : 'ההעתקה נכשלה',
                message: ok ? text : 'סמן את הטקסט והעתק ידנית',
                variant: ok ? 'success' : 'warning'
            })
        );
    }
}
