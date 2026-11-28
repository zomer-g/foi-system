import { LightningElement, api } from 'lwc';
import LightningConfirm from 'lightning/confirm';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import previewCase from '@salesforce/apex/HtlScheduledCaseController.preview';
import testSend from '@salesforce/apex/HtlScheduledCaseController.testSend';

const DT = { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' };

function errorText(e) {
    if (!e) return '';
    if (e.body && e.body.message) return e.body.message;
    return e.message || JSON.stringify(e);
}

/**
 * תצוגה מקדימה של בקשה מתוזמנת מתוך דף ה-Case: המייל כפי שיישלח מה-Case הזה, ושליחת ניסיון לכתובת שלי.
 * מוטמע בפס "הבקשה מתוזמנת לשליחה" של דף הבקשה (<c-htl-scheduled-case-preview record-id={recordId}>).
 */
export default class HtlScheduledCasePreview extends LightningElement {
    @api recordId;
    open = false;
    loading = false;
    data;
    error;

    get buttonLabel() {
        return this.open ? 'סגירת התצוגה המקדימה' : 'תצוגה מקדימה / הרצת ניסיון';
    }

    get sendAtText() {
        return this.data && this.data.sendAt ? new Date(this.data.sendAt).toLocaleString('he-IL', DT) : '';
    }

    get hasFiles() {
        return this.data && this.data.files && this.data.files.length > 0;
    }

    get filesText() {
        return this.hasFiles ? this.data.files.join(' · ') : 'אין קבצים מצורפים';
    }

    get testLabel() {
        return this.data ? `שליחת ניסיון אליי (${this.data.testAddress})` : 'שליחת ניסיון אליי';
    }

    async toggle() {
        this.open = !this.open;
        if (this.open) await this.load();
    }

    async load() {
        this.loading = true;
        this.error = null;
        try {
            this.data = await previewCase({ caseId: this.recordId });
        } catch (e) {
            this.error = errorText(e);
        } finally {
            this.loading = false;
        }
    }

    async handleTestSend() {
        const ok = await LightningConfirm.open({
            message: `לשלוח את המייל של הבקשה הזו רק אל ${this.data.testAddress}? הרשות לא תקבל דבר, והבקשה תישאר מתוזמנת.`,
            label: 'שליחת ניסיון',
            theme: 'info'
        });
        if (!ok) return;
        this.loading = true;
        try {
            await testSend({ caseId: this.recordId });
            this.dispatchEvent(new ShowToastEvent({ message: `מייל הניסיון נשלח אל ${this.data.testAddress}. הבקשה נשארה מתוזמנת.`, variant: 'success' }));
        } catch (e) {
            this.dispatchEvent(new ShowToastEvent({ message: errorText(e), variant: 'error', mode: 'sticky' }));
        } finally {
            this.loading = false;
        }
    }
}
