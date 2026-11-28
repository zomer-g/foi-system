import { LightningElement, api } from 'lwc';
import { CloseActionScreenEvent } from 'lightning/actions';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { notifyRecordUpdateAvailable } from 'lightning/uiRecordApi';
import load from '@salesforce/apex/HtlOdataSend.load';
import send from '@salesforce/apex/HtlOdataSend.send';
import prepareUpload from '@salesforce/apex/HtlOdataSend.prepareUpload';
import upload from '@salesforce/apex/HtlOdataSend.upload';

// mode="email": מייל לתיבה הייעודית (הכפתור "מידע לעם"). mode="api": העלאה ישירה דרך השירות ב-xhostd ("מידע לעם API")
export default class HtlSendToOdata extends LightningElement {
    @api mode = 'email';
    _recordId;
    result;
    ctx;
    subject;
    picked = new Set();
    messagePdf = false;
    messageId;
    notes = '';
    isPublic = false;
    confirming = false;
    loading = false;
    error;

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
            this.ctx = await load({ caseId: this._recordId });
            this.subject = this.ctx.subject;
            this.messagePdf = this.ctx.suggestMessagePdf;
            this.messageId = this.ctx.messageId;
            // תמונות חתימה וקבצים ששלחנו בעצמנו לרשות לא מסומנים מראש
            this.picked = new Set(this.ctx.files.filter((f) => f.preselected).map((f) => f.versionId));
        } catch (e) {
            this.error = this.message(e);
        } finally {
            this.loading = false;
        }
    }

    get rows() {
        return this.ctx.files.map((f) => ({ ...f, checked: this.picked.has(f.versionId) }));
    }

    get totalBytes() {
        return this.ctx.files.filter((f) => this.picked.has(f.versionId)).reduce((s, f) => s + (f.size || 0), 0);
    }

    get tooBig() {
        return this.totalBytes > this.ctx.maxBytes;
    }

    get totalLabel() {
        const mb = (this.totalBytes / 1048576).toFixed(1);
        const pdf = this.messagePdf ? ' + PDF של ההודעה' : '';
        return `${this.picked.size} נבחרו${pdf} · ${mb} MB${this.tooBig ? ' · מעל 25MB' : ''}`;
    }

    get totalCss() {
        return this.tooBig ? 'total over' : 'total';
    }

    get hasMessages() {
        return this.ctx.messages && this.ctx.messages.length > 0;
    }

    get messageOptions() {
        return this.ctx.messages.map((m) => ({ label: m.label, value: m.id }));
    }

    get noMessagePdf() {
        return !this.messagePdf;
    }

    // ההודעה שתומר ל-PDF, או null אם לא סומן
    get chosenMessage() {
        return this.messagePdf && this.messageId ? this.messageId : null;
    }

    onMessage(e) {
        this.messageId = e.detail.value;
    }

    onNotes(e) {
        this.notes = e.target.value;
    }

    get isApi() {
        return this.mode === 'api';
    }

    get header() {
        return this.isApi ? 'מידע לעם API' : 'מידע לעם';
    }

    get actionLabel() {
        if (!this.isApi) return 'שליחה';
        if (this.confirming) return 'כן, לפרסם לכולם';
        return this.isPublic ? 'המשך' : 'העלאה לאתר';
    }

    get isPrivateChoice() {
        return !this.isPublic;
    }

    get confirmCount() {
        const n = this.picked.size + (this.messagePdf ? 1 : 0);
        return n === 1 ? 'הקובץ המצורף' : `${n} הקבצים המצורפים`;
    }

    onVisibility(e) {
        this.isPublic = e.target.value === 'public';
    }

    cancelConfirm() {
        this.confirming = false;
    }

    get datasetLabel() {
        return this.ctx.datasetId ? 'יתווסף לדאטהסט הקיים של הבקשה' : 'ייווצר דאטהסט חדש, פרטי';
    }

    get warnings() {
        const w = this.ctx.warnings.filter((x) => !(this.isApi && x.includes('ODATA-MAIL')));
        if (this.isApi && !this.ctx.org) w.unshift('בכרטיס המשתמש שלך לא מולא השדה ODATA-ORG (הארגון באתר מידע לעם).');
        return w;
    }

    get toLabel() {
        return this.ctx.toAddress || 'לא הוגדרה';
    }

    get cannotSend() {
        return this.loading || !this.ctx || this.result || !(this.isApi ? this.ctx.org : this.ctx.toAddress) || !this.subject || !this.subject.trim() || this.tooBig || (this.picked.size === 0 && !this.messagePdf);
    }

    onSubject(e) {
        this.subject = e.target.value;
    }

    onMessagePdf(e) {
        this.messagePdf = e.target.checked;
    }

    onToggle(e) {
        const next = new Set(this.picked);
        if (e.target.checked) next.add(e.target.value);
        else next.delete(e.target.value);
        this.picked = next;
    }

    async send() {
        this.loading = true;
        this.error = undefined;
        if (this.isApi) {
            // פומבי: קודם שלב אזהרה, ההעלאה רק אחרי "כן, לפרסם לכולם"
            if (this.isPublic && !this.confirming) {
                this.confirming = true;
                this.loading = false;
                return;
            }
            await this.upload();
            return;
        }
        try {
            await send({
                caseId: this._recordId,
                versionIds: [...this.picked],
                subject: this.subject,
                messageId: this.chosenMessage
            });
            await notifyRecordUpdateAvailable([{ recordId: this._recordId }]);
            this.dispatchEvent(
                new ShowToastEvent({
                    title: 'נשלח למידע לעם',
                    message: `${this.picked.size + (this.messagePdf ? 1 : 0)} קבצים נשלחו אל ${this.ctx.toAddress}`,
                    variant: 'success'
                })
            );
            this.close();
        } catch (e) {
            this.error = this.message(e);
        } finally {
            this.loading = false;
        }
    }

    async upload() {
        try {
            const nonce = await prepareUpload({
                caseId: this._recordId,
                versionIds: [...this.picked],
                subject: this.subject,
                messageId: this.chosenMessage,
                notes: this.notes,
                isPublic: this.isPublic
            });
            this.confirming = false;
            const r = await upload({ caseId: this._recordId, nonce });
            await notifyRecordUpdateAvailable([{ recordId: this._recordId }]);
            if (r.error) this.error = r.error;
            else this.result = r;
        } catch (e) {
            this.error = this.message(e);
        } finally {
            this.loading = false;
        }
    }

    close() {
        this.dispatchEvent(new CloseActionScreenEvent());
        this.dispatchEvent(new CustomEvent('done'));
    }

    message(e) {
        return (e && e.body && e.body.message) || (e && e.message) || 'שגיאה לא צפויה';
    }
}
