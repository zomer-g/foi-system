import { LightningElement, api } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';

// Headless "בקשה חדשה" on the Account page: opens the bulk-send tab with this authority as recipient.
export default class HtlAuthorityNewRequest extends NavigationMixin(LightningElement) {
    @api recordId;

    @api invoke() {
        this[NavigationMixin.Navigate]({
            type: 'standard__navItemPage',
            attributes: { apiName: 'HTL_Bulk_Send' },
            state: { c__accountId: this.recordId }
        });
    }
}
