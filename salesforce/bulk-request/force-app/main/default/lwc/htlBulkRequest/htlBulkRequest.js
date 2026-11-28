import { LightningElement, wire } from 'lwc';
import { NavigationMixin, CurrentPageReference } from 'lightning/navigation';
import LightningConfirm from 'lightning/confirm';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import userId from '@salesforce/user/Id';
import getContext from '@salesforce/apex/HtlBulkRequestController.getContext';
import searchAuthorities from '@salesforce/apex/HtlBulkRequestController.searchAuthorities';
import getAuthority from '@salesforce/apex/HtlBulkRequestController.getAuthority';
import previewRequest from '@salesforce/apex/HtlBulkRequestController.preview';
import sendRequest from '@salesforce/apex/HtlBulkRequestController.send';

const SUBJECT_PREFIX = 'בקשת חופש מידע - ';
const NO_TEMPLATE = '';

// בורר התקופה: רבעון / חציון / שנה, ממלא טקסט כמו "רבעון שלישי 2026 (1.7.2026 עד 30.9.2026)"
const QUARTERS = [
    { label: 'ראשון', from: '1.1', to: '31.3' },
    { label: 'שני', from: '1.4', to: '30.6' },
    { label: 'שלישי', from: '1.7', to: '30.9' },
    { label: 'רביעי', from: '1.10', to: '31.12' }
];
const HALVES = [
    { label: 'ראשון', from: '1.1', to: '30.6' },
    { label: 'שני', from: '1.7', to: '31.12' }
];
const PERIOD_KINDS = [
    { label: 'רבעון', value: 'quarter' },
    { label: 'חציון', value: 'half' },
    { label: 'שנה', value: 'year' },
    { label: 'אחר', value: 'custom' }
];

const COLUMNS = [
    { label: 'רשות', fieldName: 'name', wrapText: true },
    { label: 'סוג', fieldName: 'type', initialWidth: 150 },
    { label: 'ממונה', fieldName: 'commissioner', wrapText: true },
    { label: 'כתובת', fieldName: 'emails', wrapText: true, cellAttributes: { class: { fieldName: 'emailClass' } } }
];

export default class HtlBulkRequest extends NavigationMixin(LightningElement) {
    userId = userId;
    columns = COLUMNS;
    previewColumns = COLUMNS;

    typeOptions = [];
    templateOptions = [{ label: 'ללא תבנית (טקסט חופשי)', value: NO_TEMPLATE }];
    canSend = false;
    senderEmail;
    fromAddress;
    bccAddress;

    selectedTypes = [];
    nameQuery = '';
    onlyWithEmail = false;
    rows = [];
    selected = new Set();
    selectedOnPage = [];
    loading = false;

    subject = '';
    body = '';
    period = '';
    detail = '';
    periodKind = 'quarter';
    periodYear;
    periodPart;
    periodKindOptions = PERIOD_KINDS;
    templateId = NO_TEMPLATE;
    bcc = true;
    files = [];
    testAddress = '';

    preview;
    result;
    busy = false;
    searchTimer;
    searchSeq = 0;
    showSchedule = false;
    scheduleDraft;

    subjectHelp = 'נושא המייל יהיה "בקשת חופש מידע - " ואחריו הנושא. הוא זהה בכל הבקשות, כדי שמענים של רשויות יקושרו אליהן.';
    bodyHelp = 'אפשר לכתוב {רשות} ו-{ממונה}, והם יוחלפו בשם הרשות ובשם הממונה. בתבנית, {טקסט_הבקשה} מוחלף בטקסט הזה.';

    @wire(getContext)
    wiredContext({ data, error }) {
        if (data) {
            this.typeOptions = data.types;
            this.templateOptions = [{ label: 'ללא תבנית (טקסט חופשי)', value: NO_TEMPLATE }, ...data.templates];
            this.canSend = data.canSend;
            this.senderEmail = data.senderEmail;
            this.fromAddress = data.fromAddress;
            this.bccAddress = data.bccAddress;
        } else if (error) {
            this.toast('שגיאה בטעינה', this.message(error), 'error');
        }
    }

    // ---------- רשות מראש מהכתובת (כפתור "בקשה חדשה" בדף הרשות: state.c__accountId) ----------

    presetAccountId;

    @wire(CurrentPageReference)
    pageRef(ref) {
        const id = ref && ref.state ? ref.state.c__accountId : undefined;
        if (!id || id === this.presetAccountId) return;
        this.presetAccountId = id;
        this.preselect(id);
    }

    async preselect(accountId) {
        try {
            const row = await getAuthority({ accountId });
            if (!row) return;
            this.selectedTypes = [];
            this.nameQuery = row.name; // מסנן פעיל, כך שהטבלה מוצגת עם הרשות הזו בלבד
            this.searchSeq++; // מבטל חיפוש קודם שעוד בדרך
            this.rows = [{ ...row, emailClass: row.hasEmail ? '' : 'slds-text-color_error' }];
            this.selected = new Set([row.id]);
            this.syncPageSelection();
            this.loading = false;
            this.preview = undefined;
        } catch (error) {
            this.toast('לא ניתן לטעון את הרשות', this.message(error), 'error');
        }
    }

    // ---------- סינון ובחירה ----------

    // רשימת כל הרשויות (כ-2,000 עם הממונים) כבדה, ולכן נטענת רק אחרי בחירת סוג או חיפוש לפי שם
    get hasFilter() {
        return this.selectedTypes.length > 0 || (this.nameQuery || '').trim().length >= 2;
    }

    handleTypes(e) {
        this.selectedTypes = e.detail.value;
        this.search();
    }

    clearTypes() {
        this.selectedTypes = [];
        this.search();
    }

    handleName(e) {
        this.nameQuery = e.target.value;
        clearTimeout(this.searchTimer);
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this.searchTimer = setTimeout(() => this.search(), 350);
    }

    handleOnlyWithEmail(e) {
        this.onlyWithEmail = e.target.checked;
        this.search();
    }

    async search() {
        const seq = ++this.searchSeq;
        if (!this.hasFilter) {
            this.rows = [];
            this.syncPageSelection();
            this.loading = false;
            return;
        }
        this.loading = true;
        try {
            const data = await searchAuthorities({
                types: this.selectedTypes,
                nameQuery: this.nameQuery,
                onlyWithEmail: this.onlyWithEmail
            });
            // תשובה של חיפוש ישן שהגיעה אחרי חיפוש חדש לא דורסת אותו
            if (seq !== this.searchSeq) return;
            this.rows = data.map((r) => ({ ...r, emailClass: r.hasEmail ? '' : 'slds-text-color_error' }));
            this.syncPageSelection();
        } catch (error) {
            this.toast('שגיאה בחיפוש', this.message(error), 'error');
        } finally {
            if (seq === this.searchSeq) this.loading = false;
        }
    }

    handleRowSelection(e) {
        const onPage = new Set(e.detail.selectedRows.map((r) => r.id));
        this.rows.forEach((r) => {
            if (onPage.has(r.id)) this.selected.add(r.id);
            else this.selected.delete(r.id);
        });
        this.selected = new Set(this.selected);
        this.syncPageSelection();
        this.preview = undefined;
    }

    selectAllResults() {
        this.rows.forEach((r) => this.selected.add(r.id));
        this.selected = new Set(this.selected);
        this.syncPageSelection();
        this.preview = undefined;
    }

    clearSelection() {
        this.selected = new Set();
        this.syncPageSelection();
        this.preview = undefined;
    }

    syncPageSelection() {
        this.selectedOnPage = this.rows.filter((r) => this.selected.has(r.id)).map((r) => r.id);
    }

    get selectedCount() {
        return this.selected.size;
    }

    get resultSummary() {
        if (!this.hasFilter) return 'בחרו סוג גוף או חפשו לפי שם (לפחות 2 אותיות) כדי להציג רשויות.';
        const missing = this.rows.filter((r) => !r.hasEmail).length;
        return `${this.rows.length} רשויות בתוצאות, ל-${missing} מהן חסרה כתובת ממונה`;
    }

    // ---------- הבקשה ----------

    handleSubject(e) {
        this.subject = e.target.value;
        this.preview = undefined;
    }

    handleBody(e) {
        this.body = e.target.value;
        this.preview = undefined;
    }

    handleTemplate(e) {
        this.templateId = e.detail.value;
        this.preview = undefined;
        if (this.needsPeriod) this.defaultPeriod();
    }

    // ---------- בורר התקופה ----------

    /** ברירת מחדל: התקופה המלאה האחרונה שהסתיימה, לפי סוג התבנית (רבעונית, חצי-שנתית, אחרת שנתית). */
    defaultPeriod() {
        const label = (this.chosenTemplate && this.chosenTemplate.label) || '';
        const now = new Date();
        const y = now.getFullYear();
        const m = now.getMonth(); // 0-11
        if (label.includes('רבעוני')) {
            const q = Math.floor(m / 3); // הרבעון הנוכחי, 0-3
            this.periodKind = 'quarter';
            this.periodYear = String(q === 0 ? y - 1 : y);
            this.periodPart = String(q === 0 ? 3 : q - 1);
        } else if (label.includes('חצי')) {
            this.periodKind = 'half';
            this.periodYear = String(m < 6 ? y - 1 : y);
            this.periodPart = String(m < 6 ? 1 : 0);
        } else {
            this.periodKind = 'year';
            this.periodYear = String(y - 1);
            this.periodPart = undefined;
        }
        this.composePeriod();
    }

    composePeriod() {
        const y = this.periodYear;
        if (!y || this.periodKind === 'custom') return;
        let text;
        if (this.periodKind === 'year') {
            text = `שנת ${y} (1.1.${y} עד 31.12.${y})`;
        } else {
            const parts = this.periodKind === 'quarter' ? QUARTERS : HALVES;
            const p = parts[Number(this.periodPart)];
            if (!p) return;
            const name = this.periodKind === 'quarter' ? 'רבעון' : 'חציון';
            text = `${name} ${p.label} ${y} (${p.from}.${y} עד ${p.to}.${y})`;
        }
        this.period = text;
        this.preview = undefined;
    }

    handlePeriodKind(e) {
        this.periodKind = e.detail.value;
        if (this.periodKind === 'custom') return;
        if (!this.periodYear) this.periodYear = String(new Date().getFullYear());
        const max = this.periodKind === 'quarter' ? 3 : this.periodKind === 'half' ? 1 : -1;
        if (max < 0) this.periodPart = undefined;
        else if (this.periodPart === undefined || Number(this.periodPart) > max) this.periodPart = '0';
        this.composePeriod();
    }

    handlePeriodYear(e) {
        this.periodYear = e.detail.value;
        this.composePeriod();
    }

    handlePeriodPart(e) {
        this.periodPart = e.detail.value;
        this.composePeriod();
    }

    get periodIsPreset() {
        return this.periodKind !== 'custom';
    }

    get periodHasPart() {
        return this.periodKind === 'quarter' || this.periodKind === 'half';
    }

    get periodPartLabel() {
        return this.periodKind === 'quarter' ? 'רבעון' : 'חציון';
    }

    get periodPartOptions() {
        const parts = this.periodKind === 'quarter' ? QUARTERS : HALVES;
        return parts.map((p, i) => ({ label: p.label, value: String(i) }));
    }

    get yearOptions() {
        const y = new Date().getFullYear();
        return [y - 3, y - 2, y - 1, y, y + 1].map((v) => ({ label: String(v), value: String(v) }));
    }

    handlePeriod(e) {
        this.period = e.target.value;
        this.preview = undefined;
    }

    handleDetail(e) {
        this.detail = e.target.value;
        this.preview = undefined;
    }

    handleBcc(e) {
        this.bcc = e.target.checked;
    }

    handleUpload(e) {
        this.files = [...this.files, ...e.detail.files.map((f) => ({ documentId: f.documentId, name: f.name }))];
    }

    removeFile(e) {
        const id = e.target.name;
        this.files = this.files.filter((f) => f.documentId !== id);
    }

    handleTestAddress(e) {
        this.testAddress = e.target.value;
    }

    get fullSubject() {
        return SUBJECT_PREFIX + (this.subject || '').trim();
    }

    get templateHelp() {
        return this.templateOptions.length > 1
            ? 'תבניות מהתיקייה "בקשות חופש מידע - הצלחה". הנושא נקבע תמיד מהשדה "נושא". התזכורת וההתראה לפני עתירה לא מוצעות כאן, כי הן נשלחות מתוך בקשה קיימת.'
            : 'עדיין אין תבניות בתיקייה "בקשות חופש מידע - הצלחה". אפשר לכתוב טקסט חופשי.';
    }

    get chosenTemplate() {
        return this.templateId ? this.templateOptions.find((t) => t.value === this.templateId) : undefined;
    }

    get needsPeriod() {
        return !!(this.chosenTemplate && this.chosenTemplate.needsPeriod);
    }

    get needsDetail() {
        return !!(this.chosenTemplate && this.chosenTemplate.needsDetail);
    }

    // טקסט חופשי, או תבנית שקוראת את נוסח הבקשה (בקשה כללית)
    get bodyRequired() {
        return !this.chosenTemplate || !!this.chosenTemplate.needsBody;
    }

    // לתבנית שאינה קוראת את נוסח הבקשה אין לאן להכניס אותו, ולכן השדה מוסתר (אלא אם כבר נכתב בו טקסט)
    get showBody() {
        return this.bodyRequired || !!this.body;
    }

    get hasTemplateFields() {
        return this.needsPeriod || this.needsDetail;
    }

    get bccLabel() {
        return `עותק BCC ל-${this.bccAddress || 'השולח'}`;
    }

    get fromLabel() {
        return this.fromAddress || this.senderEmail;
    }

    get noRows() {
        return this.rows.length === 0;
    }

    get noSelection() {
        return this.selected.size === 0;
    }

    get previewDisabled() {
        return this.busy || this.selected.size === 0;
    }

    get bodyLabel() {
        return this.chosenTemplate ? 'נוסח הבקשה (נכנס לתבנית)' : 'נוסח הבקשה';
    }

    /** מסמן שדות חובה ריקים. הרצת ניסיון ושליחה לא יוצאות לשרת כשחסר שדה. */
    requiredFilled() {
        let ok = true;
        this.template.querySelectorAll('.req').forEach((el) => {
            if (!el.reportValidity()) ok = false;
        });
        return ok;
    }

    // ---------- תצוגה מקדימה ושליחה ----------

    buildRequest(testAddress) {
        return {
            accountIds: [...this.selected],
            subject: this.subject,
            body: this.body,
            period: this.needsPeriod ? this.period : null,
            detail: this.needsDetail ? this.detail : null,
            templateId: this.templateId || null,
            bcc: this.bcc,
            contentDocumentIds: this.files.map((f) => f.documentId),
            testAddress: testAddress || null
        };
    }

    async runPreview() {
        if (!this.requiredFilled()) {
            this.toast('חסרים שדות', 'יש למלא את כל שדות החובה של התבנית לפני הרצת הניסיון.', 'warning');
            return;
        }
        this.busy = true;
        this.result = undefined;
        try {
            this.preview = await previewRequest({ req: this.buildRequest() });
            this.canSend = this.preview.canSend;
        } catch (error) {
            this.preview = undefined;
            this.toast('לא ניתן להציג', this.message(error), 'error');
        } finally {
            this.busy = false;
        }
    }

    get recipientCount() {
        return this.preview ? this.preview.recipients.length : 0;
    }

    get missingCount() {
        return this.preview ? this.preview.missing.length : 0;
    }

    get missingLabel() {
        return `רשויות שחסרה להן כתובת ממונה (${this.missingCount})`;
    }

    get recipientsLabel() {
        return `רשימת הנמענים (${this.recipientCount})`;
    }

    get cannotSend() {
        return !this.canSend;
    }

    get sendLabel() {
        return `שליחה ל-${this.recipientCount} רשויות`;
    }

    get sendDisabled() {
        return this.busy || !this.canSend || this.recipientCount === 0;
    }

    get testDisabled() {
        return this.busy || !this.canSend || !this.testAddress;
    }

    // ---------- תזמון (רכיב c-htl-bulk-schedule מפרויקט bulk-schedule) ----------

    get scheduleLabel() {
        return this.showSchedule ? 'סגירת התזמון' : 'תזמון שליחה';
    }

    toggleSchedule() {
        if (this.showSchedule) {
            this.showSchedule = false;
            return;
        }
        // אובייקט קבוע: הרכיב פותח את הטופס מחדש בכל פעם ש-draft משתנה
        this.scheduleDraft = {
            ...this.buildRequest(null),
            types: [...this.selectedTypes],
            periodKind: this.needsPeriod ? this.periodKind : null,
            accounts: this.preview ? [...this.preview.recipients, ...this.preview.missing] : []
        };
        this.showSchedule = true;
    }

    handleScheduled() {
        this.showSchedule = false;
        this.toast('התזמון נשמר', 'אפשר לראות ולערוך אותו בלשונית "תזמון בקשות רוחביות".', 'success');
    }

    async sendTest() {
        const ok = await LightningConfirm.open({
            label: 'שליחת ניסיון',
            message: `יישלח מייל אחד ל-${this.testAddress}, עבור "${this.preview.sampleAuthority}". ייפתח Case אחד, מקושר לרשות הזו.`,
            theme: 'warning'
        });
        if (ok) await this.doSend(this.testAddress);
    }

    async sendAll() {
        const ok = await LightningConfirm.open({
            label: 'שליחה לרשויות',
            message: `יישלחו ${this.recipientCount} מיילים לממונים, וייפתח Case לכל רשות. אי אפשר לבטל אחרי השליחה. להמשיך?`,
            theme: 'error'
        });
        if (ok) await this.doSend(null);
    }

    async doSend(testAddress) {
        this.busy = true;
        try {
            const id = await sendRequest({ req: this.buildRequest(testAddress) });
            const url = await this[NavigationMixin.GenerateUrl]({
                type: 'standard__recordPage',
                attributes: { recordId: id, objectApiName: 'HTL_Bulk_Request__c', actionName: 'view' }
            });
            this.result = {
                url,
                name: 'לרשומת הבקשה הרוחבית',
                message: testAddress
                    ? `שליחת הניסיון ל-${testAddress} התחילה.`
                    : `השליחה ל-${this.recipientCount} רשויות התחילה ורצה ברקע. הסיכום יופיע ברשומה.`
            };
            this.preview = undefined;
            this.toast('נשלח לתור', this.result.message, 'success');
        } catch (error) {
            this.toast('השליחה נכשלה', this.message(error), 'error');
        } finally {
            this.busy = false;
        }
    }

    // ---------- עזר ----------

    message(error) {
        return (error && error.body && error.body.message) || (error && error.message) || 'שגיאה לא ידועה';
    }

    toast(title, message, variant) {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
