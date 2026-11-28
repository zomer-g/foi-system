import { LightningElement, api } from 'lwc';
import { CloseActionScreenEvent } from 'lightning/actions';

// הכפתור "מידע לעם API": אותו חלון של "מידע לעם", במצב העלאה ישירה דרך השירות ב-xhostd
export default class HtlUploadToOdata extends LightningElement {
    @api recordId;

    close() {
        this.dispatchEvent(new CloseActionScreenEvent());
    }
}
