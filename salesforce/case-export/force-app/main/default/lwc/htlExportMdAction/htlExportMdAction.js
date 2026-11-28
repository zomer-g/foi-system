import { LightningElement, api } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';
import { CloseActionScreenEvent } from 'lightning/actions';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import getInfo from '@salesforce/apex/HtlCaseExportController.getInfo';
import getMarkdown from '@salesforce/apex/HtlCaseExportController.getMarkdown';
import saveMarkdown from '@salesforce/apex/HtlCaseExportController.saveMarkdown';

export default class HtlExportMdAction extends NavigationMixin(LightningElement) {
    info;
    error;
    loading = true;
    _recordId;

    @api
    get recordId() {
        return this._recordId;
    }
    set recordId(value) {
        this._recordId = value;
        if (value) this.load();
    }

    get notReady() {
        return !this.info || this.loading;
    }

    async load() {
        this.loading = true;
        try {
            this.info = await getInfo({ caseId: this._recordId });
        } catch (e) {
            this.fail(e);
        } finally {
            this.loading = false;
        }
    }

    async download() {
        this.loading = true;
        this.error = undefined;
        try {
            const res = await getMarkdown({ caseId: this.info.rootId });
            // Lightning Web Security rejects text/* blob types; the bytes are UTF-8 either way
            const bytes = new TextEncoder().encode(res.content);
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = res.fileName;
            a.style.display = 'none';
            this.template.querySelector('.host').appendChild(a);
            a.click();
            a.remove();
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            this.close();
        } catch (e) {
            this.fail(e);
        } finally {
            this.loading = false;
        }
    }

    async save() {
        this.loading = true;
        this.error = undefined;
        try {
            const docId = await saveMarkdown({ caseId: this.info.rootId });
            this.dispatchEvent(new ShowToastEvent({ title: 'הקובץ נשמר בבקשה ' + this.info.caseNumber, variant: 'success' }));
            this[NavigationMixin.Navigate]({
                type: 'standard__namedPage',
                attributes: { pageName: 'filePreview' },
                state: { selectedRecordId: docId }
            });
            this.close();
        } catch (e) {
            this.fail(e);
        } finally {
            this.loading = false;
        }
    }

    fail(e) {
        this.error = e?.body?.message || e?.message || 'שגיאה';
    }

    close() {
        this.dispatchEvent(new CloseActionScreenEvent());
    }
}
