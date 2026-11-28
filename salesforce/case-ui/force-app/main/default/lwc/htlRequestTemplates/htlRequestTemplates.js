import { LightningElement, api, wire } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';
import { encodeDefaultFieldValues } from 'lightning/pageReferenceUtils';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { getRecord } from 'lightning/uiRecordApi';
import panel from '@salesforce/apex/HtlRequestTemplatesController.panel';
import render from '@salesforce/apex/HtlRequestTemplatesController.render';

// A slim bar of template buttons; a click opens the email composer with the merged template.
// Before the request is sent it offers every template, afterwards only reminder and pre-petition.
export default class HtlRequestTemplates extends NavigationMixin(LightningElement) {
    @api recordId;
    templates = [];
    sent = false;
    scheduled = false;
    scheduledAt;
    scheduleId;
    loaded = false;
    busy = false;

    // reload when the request changes, e.g. once the first email went out
    @wire(getRecord, { recordId: '$recordId', fields: ['Case.SystemModstamp'] })
    async caseChanged() {
        if (!this.recordId) return;
        try {
            const p = await panel({ caseId: this.recordId });
            this.templates = p.templates;
            this.sent = p.sent;
            this.scheduled = p.scheduled;
            this.scheduledAt = p.scheduledAt;
            this.scheduleId = p.scheduleId;
            this.loaded = true;
        } catch (e) {
            this.toast('error', 'לא ניתן לטעון את התבניות', e.body?.message || e.message);
        }
    }

    // the schedule record if the Case knows it, otherwise the scheduling tab
    openSchedule() {
        this[NavigationMixin.Navigate](
            this.scheduleId
                ? { type: 'standard__recordPage', attributes: { recordId: this.scheduleId, actionName: 'view' } }
                : { type: 'standard__navItemPage', attributes: { apiName: 'HTL_Bulk_Schedules' } }
        );
    }

    // templates by folder; the folder name is shown only when there is more than one (an admin-owned Case)
    get groups() {
        const byFolder = new Map();
        this.templates.forEach((t) => {
            if (!byFolder.has(t.folder)) byFolder.set(t.folder, []);
            byFolder.get(t.folder).push(t);
        });
        const showName = byFolder.size > 1;
        return [...byFolder].map(([name, templates]) => ({ name, templates, showName }));
    }

    get isEmpty() {
        return this.loaded && this.templates.length === 0;
    }

    get heading() {
        return this.sent ? 'המשך טיפול:' : 'שליחה מתבנית:';
    }

    async handleClick(event) {
        this.busy = true;
        try {
            const d = await render({ caseId: this.recordId, templateId: event.target.dataset.id });
            if (d.missing.length) {
                this.toast('warning', 'שדות חסרים בבקשה', 'התבנית משתמשת ב: ' + d.missing.join(', ') + '. כדאי למלא ולפתוח שוב.');
            }
            const values = { HtmlBody: d.htmlBody, Subject: d.subject };
            if (d.toAddress) values.ToAddress = d.toAddress;
            this[NavigationMixin.Navigate]({
                type: 'standard__quickAction',
                attributes: { apiName: 'Case.SendEmail' },
                state: { recordId: this.recordId, defaultFieldValues: encodeDefaultFieldValues(values) }
            });
        } catch (e) {
            this.toast('error', 'שגיאה', e.body?.message || e.message);
        } finally {
            this.busy = false;
        }
    }

    toast(variant, title, message) {
        this.dispatchEvent(new ShowToastEvent({ variant, title, message }));
    }
}
