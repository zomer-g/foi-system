import { LightningElement, api } from 'lwc';
import { CloseActionScreenEvent } from 'lightning/actions';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import getInfo from '@salesforce/apex/HtlCaseExportController.getInfo';

export default class HtlExportPdfAction extends LightningElement {
    info;
    error;
    loading = true;
    opened = false;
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
        return !this.info;
    }

    async load() {
        this.loading = true;
        try {
            this.info = await getInfo({ caseId: this._recordId });
        } catch (e) {
            this.error = e?.body?.message || e?.message || 'שגיאה';
        } finally {
            this.loading = false;
        }
    }

    openPrint() {
        // devconsole=1 skips the Development Mode frame, which would otherwise print only one scrolling page
        window.open('/apex/HtlCaseExportPrint?id=' + this.info.rootId + '&core.apexpages.request.devconsole=1', '_blank');
        this.opened = true;
    }

    handleUploaded(event) {
        const n = event.detail.files.length;
        this.dispatchEvent(new ShowToastEvent({
            title: 'הקובץ נשמר בבקשה ' + this.info.caseNumber,
            message: n + ' קבצים',
            variant: 'success'
        }));
        this.close();
    }

    close() {
        this.dispatchEvent(new CloseActionScreenEvent());
    }
}
