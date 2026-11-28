import { LightningElement, api } from 'lwc';
import { CloseActionScreenEvent } from 'lightning/actions';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { notifyRecordUpdateAvailable } from 'lightning/uiRecordApi';
import load from '@salesforce/apex/HtlManualLink.load';
import find from '@salesforce/apex/HtlManualLink.find';
import link from '@salesforce/apex/HtlManualLink.link';

export default class HtlLinkToRequest extends LightningElement {
    _recordId;
    ctx;
    requests = [];
    docType;
    docDate;
    term = '';
    selected;
    loading = false;
    error;
    searchTimer;

    @api
    get recordId() {
        return this._recordId;
    }
    set recordId(v) {
        this._recordId = v;
        if (v && !this.ctx) this.init();
    }

    async init() {
        this.loading = true;
        try {
            this.ctx = await load({ replyId: this._recordId, term: null });
            this.requests = this.ctx.requests;
            this.docType = this.ctx.suggestedType;
            this.docDate = this.ctx.messageDate;
            this.selected = this.ctx.currentParentId || (this.requests[0] && this.requests[0].suggested ? this.requests[0].id : undefined);
        } catch (e) {
            this.error = this.message(e);
        } finally {
            this.loading = false;
        }
    }

    get rows() {
        return this.requests.map((r) => ({
            ...r,
            checked: r.id === this.selected,
            css: r.id === this.selected ? 'item picked' : 'item'
        }));
    }

    get noRows() {
        return this.ctx && this.requests.length === 0;
    }

    get cannotSave() {
        return !this.selected || !this.docType || this.loading;
    }

    // סיווג קיים שהמשתמש משנה: מסבירים מה יקרה לבקשה
    get typeChanged() {
        return this.ctx && this.ctx.isLinked && this.docType && this.docType !== this.ctx.detectedType;
    }

    get saveLabel() {
        return this.ctx && this.ctx.isLinked ? 'עדכן שיוך' : 'שייך';
    }

    onType(e) {
        this.docType = e.detail.value;
    }

    onDate(e) {
        this.docDate = e.target.value;
    }

    onPick(e) {
        this.selected = e.target.value;
    }

    onSearch(e) {
        this.term = e.target.value;
        clearTimeout(this.searchTimer);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.searchTimer = setTimeout(() => this.runSearch(), 300);
    }

    async runSearch() {
        try {
            this.requests = await find({ replyId: this._recordId, term: this.term });
        } catch (e) {
            this.error = this.message(e);
        }
    }

    async save() {
        this.loading = true;
        this.error = undefined;
        try {
            const requestId = await link({
                replyId: this._recordId,
                requestId: this.selected,
                docType: this.docType,
                docDate: this.docDate
            });
            await notifyRecordUpdateAvailable([{ recordId: this._recordId }, { recordId: requestId }]);
            this.dispatchEvent(
                new ShowToastEvent({ title: 'המענה שויך לבקשה', message: 'התאריכים והסטטוס של הבקשה עודכנו.', variant: 'success' })
            );
            this.close();
        } catch (e) {
            this.error = this.message(e);
        } finally {
            this.loading = false;
        }
    }

    close() {
        this.dispatchEvent(new CloseActionScreenEvent());
    }

    message(e) {
        return (e && e.body && e.body.message) || (e && e.message) || 'שגיאה לא צפויה';
    }
}
