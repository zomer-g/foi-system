import { LightningElement, api, wire } from 'lwc';
import { gql, graphql } from 'lightning/uiGraphQLApi';

// Root FOI requests (ParentId = null: linked replies are left out) of an authority (Account page)
// or of a commissioner (Contact page), latest legal deadline first. Open and closed are separate
// wires: the LDS GraphQL client failed on one aliased query holding both lists.
const BY_ACCOUNT = gql`
    query by_account($id: ID, $closed: Boolean, $first: Int, $after: String) {
        uiapi {
            query {
                Case(
                    where: { and: [{ AccountId: { eq: $id } }, { ParentId: { eq: null } }, { IsClosed: { eq: $closed } }] }
                    orderBy: { HTL_Legal_Deadline__c: { order: DESC }, CreatedDate: { order: DESC } }
                    first: $first
                    after: $after
                ) {
                    totalCount
                    pageInfo { hasNextPage endCursor }
                    edges {
                        node {
                            Id
                            CaseNumber { value }
                            Subject { value }
                            Subject_R__c { value }
                            Status { value displayValue }
                            Request_d__c { value displayValue }
                            HTL_Legal_Deadline__c { value displayValue }
                            HTL_Deadline_Status__c { value }
                            HTL_Days_Left__c { value }
                            HTL_Bulk_Request__c { value }
                            HTL_Bulk_Request__r { Name { value } }
                            CreatedBy { Name { value } }
                        }
                    }
                }
            }
        }
    }
`;

const BY_CONTACT = gql`
    query by_contact($id: ID, $closed: Boolean, $first: Int, $after: String) {
        uiapi {
            query {
                Case(
                    where: { and: [{ ContactId: { eq: $id } }, { ParentId: { eq: null } }, { IsClosed: { eq: $closed } }] }
                    orderBy: { HTL_Legal_Deadline__c: { order: DESC }, CreatedDate: { order: DESC } }
                    first: $first
                    after: $after
                ) {
                    totalCount
                    pageInfo { hasNextPage endCursor }
                    edges {
                        node {
                            Id
                            CaseNumber { value }
                            Subject { value }
                            Subject_R__c { value }
                            Status { value displayValue }
                            Request_d__c { value displayValue }
                            HTL_Legal_Deadline__c { value displayValue }
                            HTL_Deadline_Status__c { value }
                            HTL_Days_Left__c { value }
                            HTL_Bulk_Request__c { value }
                            HTL_Bulk_Request__r { Name { value } }
                            CreatedBy { Name { value } }
                        }
                    }
                }
            }
        }
    }
`;

const PAGE = 20;
const STATUS_CLASS = { 'חלף המועד': 'dl dl_late', 'המועד מתקרב': 'dl dl_soon', 'במועד': 'dl dl_ok' };
const val = (f) => (f ? f.value : null);
const shown = (f) => (f ? f.displayValue || f.value : null);

function row(n) {
    const bulkId = val(n.HTL_Bulk_Request__c);
    const deadlineStatus = val(n.HTL_Deadline_Status__c);
    return {
        id: n.Id,
        url: '/' + n.Id,
        number: val(n.CaseNumber),
        subject: val(n.Subject_R__c) || val(n.Subject),
        status: shown(n.Status),
        requested: shown(n.Request_d__c),
        deadline: shown(n.HTL_Legal_Deadline__c),
        deadlineStatus,
        deadlineClass: STATUS_CLASS[deadlineStatus] || 'dl',
        bulkUrl: bulkId ? '/' + bulkId : null,
        bulkName: n.HTL_Bulk_Request__r ? val(n.HTL_Bulk_Request__r.Name) : null,
        sender: n.CreatedBy && n.CreatedBy.Name ? n.CreatedBy.Name.value : null
    };
}

export default class HtlAuthorityRequests extends LightningElement {
    @api recordId;
    @api objectApiName;

    openRows = [];
    closedRows = [];
    openTotal = 0;
    closedTotal = 0;
    openNext;
    closedNext;
    openAfter;
    closedAfter;
    showClosed = false;
    openLoaded = false;
    closedLoaded = false;
    error;

    get query() {
        return this.objectApiName === 'Contact' ? BY_CONTACT : BY_ACCOUNT;
    }
    get openVariables() {
        return { id: this.recordId, closed: false, first: PAGE, after: this.openAfter || null };
    }
    get closedVariables() {
        return { id: this.recordId, closed: true, first: PAGE, after: this.closedAfter || null };
    }

    @wire(graphql, { query: '$query', variables: '$openVariables' })
    wiredOpen({ data, errors }) {
        const page = this.read(data, errors);
        if (!page) return;
        this.openRows = this.openAfter ? this.merge(this.openRows, page.rows) : page.rows;
        this.openTotal = page.total;
        this.openNext = page.next;
        this.openLoaded = true;
    }

    @wire(graphql, { query: '$query', variables: '$closedVariables' })
    wiredClosed({ data, errors }) {
        const page = this.read(data, errors);
        if (!page) return;
        this.closedRows = this.closedAfter ? this.merge(this.closedRows, page.rows) : page.rows;
        this.closedTotal = page.total;
        this.closedNext = page.next;
        this.closedLoaded = true;
    }

    read(data, errors) {
        if (errors) {
            this.error = errors.map((e) => e.message).join('; ');
            return null;
        }
        if (!data) return null;
        const c = data.uiapi.query.Case;
        return {
            rows: c.edges.map((e) => row(e.node)),
            total: c.totalCount,
            next: c.pageInfo.hasNextPage ? c.pageInfo.endCursor : null
        };
    }

    get loaded() {
        return this.openLoaded && this.closedLoaded;
    }

    merge(rows, page) {
        const seen = new Set(rows.map((r) => r.id));
        return rows.concat(page.filter((r) => !seen.has(r.id)));
    }

    get title() {
        const who = this.objectApiName === 'Contact' ? 'בקשות שהממונה טיפל בהן' : 'בקשות לרשות';
        return `${who} (${this.openTotal + this.closedTotal})`;
    }
    get summary() {
        return `${this.openTotal} פתוחות · ${this.closedTotal} סגורות`;
    }
    get isEmpty() {
        return this.loaded && this.openTotal + this.closedTotal === 0;
    }
    get hasAny() {
        return this.openTotal + this.closedTotal > 0;
    }
    get hasOpen() {
        return this.openRows.length > 0;
    }
    get hasClosed() {
        return this.closedTotal > 0;
    }
    get closedToggleLabel() {
        return this.showClosed ? 'הסתר סגורות' : `הצג סגורות (${this.closedTotal})`;
    }
    get openMore() {
        return !!this.openNext;
    }
    get closedMore() {
        return this.showClosed && !!this.closedNext;
    }
    get viewAllUrl() {
        const obj = this.objectApiName === 'Contact' ? 'Contact' : 'Account';
        return `/lightning/r/${obj}/${this.recordId}/related/Cases/view`;
    }

    loadMoreOpen() {
        this.openAfter = this.openNext;
    }
    loadMoreClosed() {
        this.closedAfter = this.closedNext;
    }
    toggleClosed() {
        this.showClosed = !this.showClosed;
    }
}
