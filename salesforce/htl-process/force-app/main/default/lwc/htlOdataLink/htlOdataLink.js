import { LightningElement, api, wire } from 'lwc';
import { getRecord, getFieldValue } from 'lightning/uiRecordApi';
import LINK from '@salesforce/schema/Case.odata_link__c';
import PARENT_LINK from '@salesforce/schema/Case.Parent.odata_link__c';

// הקישור לדאטהסט במידע לעם נשמר בבקשה; בתיק מענה - נלקח מהבקשה שמעליו
export default class HtlOdataLink extends LightningElement {
    @api recordId;
    record;

    @wire(getRecord, { recordId: '$recordId', fields: [LINK], optionalFields: [PARENT_LINK] })
    wired({ data }) {
        if (data) this.record = data;
    }

    get url() {
        if (!this.record) return null;
        return getFieldValue(this.record, LINK) || getFieldValue(this.record, PARENT_LINK);
    }

    open() {
        window.open(this.url, '_blank', 'noopener');
    }
}
