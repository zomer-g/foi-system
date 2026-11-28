import { LightningElement, api, wire } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';
import LightningConfirm from 'lightning/confirm';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import getContext from '@salesforce/apex/HtlBulkRequestController.getContext';
import searchAuthorities from '@salesforce/apex/HtlBulkRequestController.searchAuthorities';
import getState from '@salesforce/apex/HtlBulkScheduleController.getState';
import getDetail from '@salesforce/apex/HtlBulkScheduleController.getDetail';
import saveSchedule from '@salesforce/apex/HtlBulkScheduleController.save';
import setPaused from '@salesforce/apex/HtlBulkScheduleController.setPaused';
import removeSchedule from '@salesforce/apex/HtlBulkScheduleController.remove';
import removeFile from '@salesforce/apex/HtlBulkScheduleController.removeFile';
import dryRun from '@salesforce/apex/HtlBulkScheduleController.dryRun';
import runNow from '@salesforce/apex/HtlBulkScheduleController.runNow';
import setPausedAll from '@salesforce/apex/HtlBulkScheduleController.setPausedAll';

const ONCE = 'חד פעמי';
const FIXED = 'רשימה קבועה';
const BY_TYPE = 'לפי סוג רשות';
const FREQUENCIES = ['חד פעמי', 'חודשי', 'רבעוני', 'חצי שנתי', 'שנתי'].map((v) => ({ label: v, value: v }));
const SELECTIONS = [
    { label: 'לפי סוג רשות (רשויות חדשות מהסוג נכנסות בכל הרצה)', value: BY_TYPE },
    { label: 'רשימה קבועה של רשויות', value: FIXED }
];
const PERIOD_MODES = [
    { label: 'ללא', value: 'ללא' },
    { label: 'התקופה הקודמת (מחושבת בכל הרצה)', value: 'התקופה הקודמת' },
    { label: 'טקסט קבוע', value: 'קבועה' }
];
const PERIOD_UNITS = ['רבעון', 'חודש', 'חצי שנה', 'שנה'].map((v) => ({ label: v, value: v }));
const UNIT_FOR = { 'חודשי': 'חודש', 'רבעוני': 'רבעון', 'חצי שנתי': 'חצי שנה', 'שנתי': 'שנה' };
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const QUARTERS = ['ראשון', 'שני', 'שלישי', 'רביעי'];
const DT = { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' };

function errorText(e) {
    if (!e) return '';
    if (e.body && e.body.message) return e.body.message;
    if (e.body && Array.isArray(e.body.pageErrors) && e.body.pageErrors.length) return e.body.pageErrors[0].message;
    return e.message || JSON.stringify(e);
}

function fmtDate(d) {
    return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
}

/** אותו חישוב כמו HtlBulkScheduleService.previousPeriod, לתצוגה בטופס בלבד. */
function previousPeriod(unit, date) {
    const len = unit === 'חודש' ? 1 : unit === 'חצי שנה' ? 6 : unit === 'שנה' ? 12 : 3;
    const idx = Math.floor(date.getMonth() / len);
    const start = new Date(date.getFullYear(), idx * len - len, 1);
    const last = new Date(start.getFullYear(), start.getMonth() + len, 0);
    const y = start.getFullYear();
    const k = Math.floor(start.getMonth() / len);
    let name;
    if (len === 1) name = `${MONTHS[start.getMonth()]} ${y}`;
    else if (len === 3) name = `רבעון ${QUARTERS[k]} ${y}`;
    else if (len === 6) name = `חציון ${k === 0 ? 'ראשון' : 'שני'} ${y}`;
    else name = `שנת ${y}`;
    return `${name} (${fmtDate(start)} עד ${fmtDate(last)})`;
}

function emptyForm() {
    const next = new Date(Date.now() + 15 * 60000);
    next.setSeconds(0, 0);
    return {
        id: null,
        name: '',
        frequency: ONCE,
        nextRun: next.toISOString(),
        selectionMode: BY_TYPE,
        types: [],
        accountIds: [],
        templateId: '',
        subject: '',
        body: '',
        periodMode: 'ללא',
        period: '',
        periodUnit: 'רבעון',
        detail: '',
        bcc: true,
        maxRecipients: null,
        notifyEmail: '',
        contentDocumentIds: []
    };
}

export default class HtlBulkSchedule extends NavigationMixin(LightningElement) {
    state;
    context;
    loading = false;
    error;

    // טופס
    form;
    fixedAccounts = [];
    searchText = '';
    searchResults = [];
    files = [];

    // פרטי תזמון
    selectedId;
    detail;
    dry;

    frequencies = FREQUENCIES;
    selections = SELECTIONS;
    periodModes = PERIOD_MODES;
    periodUnits = PERIOD_UNITS;

    /**
     * מסך השליחה הרוחבית מעביר לכאן את הבקשה שבנה: {accountIds, types, subject, body, period, detail, templateId, bcc, contentDocumentIds}.
     * הטופס נפתח מלא בפרטים האלה, ואפשר לבחור מועד ותדירות.
     */
    @api
    get draft() {
        return this._draft;
    }
    set draft(value) {
        this._draft = value;
        if (value) this.openFromDraft(value);
    }

    @wire(getContext)
    wiredContext({ data, error }) {
        if (data) this.context = data;
        if (error) this.error = errorText(error);
    }

    connectedCallback() {
        this.refresh();
    }

    async refresh() {
        try {
            this.state = await getState();
            if (this.selectedId) await this.loadDetail(this.selectedId);
        } catch (e) {
            this.error = errorText(e);
        }
    }

    // ---------- רשימה ----------

    get rows() {
        if (!this.state) return [];
        return this.state.schedules.map((r) => ({
            ...r,
            nextRunText: r.nextRun ? new Date(r.nextRun).toLocaleString('he-IL', DT) : '—',
            lastRunText: r.lastRun ? new Date(r.lastRun).toLocaleString('he-IL', DT) : '—',
            statusClass: 'slds-badge ' + (r.status === 'פעיל' ? 'slds-theme_success' : r.status === 'ממתין לאישור' ? 'slds-theme_warning' : ''),
            isHeld: r.status === 'ממתין לאישור',
            canApprove: r.status === 'ממתין לאישור' && r.isMine,
            canRunNow: r.isMine && r.status !== 'הסתיים' && r.status !== 'ממתין לאישור',
            pauseLabel: r.status === 'פעיל' || r.status === 'ממתין לאישור' ? 'השהה' : 'הפעל',
            rowClass: r.id === this.selectedId ? 'selected' : ''
        }));
    }

    get hasRows() {
        return this.rows.length > 0;
    }

    get pausedAll() {
        return this.state && this.state.pausedAll;
    }

    get canSchedule() {
        return this.state && this.state.canSchedule;
    }

    async togglePauseAll(event) {
        const paused = event.target.checked;
        try {
            await setPausedAll({ paused });
            this.toast(paused ? 'כל התזמונים מושהים. לא תישלח שום בקשה מתוזמנת.' : 'התזמונים חודשו.', paused ? 'warning' : 'success');
            await this.refresh();
        } catch (e) {
            this.toast(errorText(e), 'error');
        }
    }

    async handleRowAction(event) {
        const { action, id } = event.currentTarget.dataset;
        const row = this.state.schedules.find((r) => r.id === id);
        try {
            if (action === 'open') {
                this.selectedId = id;
                this.dry = null;
                await this.loadDetail(id);
            } else if (action === 'edit') {
                await this.openEdit(id);
            } else if (action === 'pause') {
                const pause = row.status === 'פעיל' || row.status === 'ממתין לאישור';
                await setPaused({ scheduleId: id, paused: pause });
                this.toast(pause ? 'התזמון הושהה.' : 'התזמון הופעל.', 'success');
                await this.refresh();
            } else if (action === 'dry') {
                this.selectedId = id;
                await this.loadDetail(id);
                await this.runDry(id);
            } else if (action === 'run') {
                await this.confirmRun(row);
            } else if (action === 'delete') {
                const ok = await LightningConfirm.open({
                    message: `למחוק את התזמון "${row.name}"? הבקשות המתוזמנות שעוד לא נשלחו ייסגרו ("תזמון בוטל"). בקשות שכבר נשלחו יישארו.`,
                    label: 'מחיקת תזמון',
                    theme: 'warning'
                });
                if (!ok) return;
                await removeSchedule({ scheduleId: id });
                if (this.selectedId === id) {
                    this.selectedId = null;
                    this.detail = null;
                }
                this.toast('התזמון נמחק.', 'success');
                await this.refresh();
            }
        } catch (e) {
            this.toast(errorText(e), 'error');
        }
    }

    async confirmRun(row) {
        const count = row.isHeld ? row.pendingCount : null;
        const ok = await LightningConfirm.open({
            message: row.isHeld
                ? `לשלוח עכשיו את הבקשה "${row.subject}" ל-${count} רשויות (מעל התקרה ${row.maxRecipients})?`
                : `להריץ עכשיו את התזמון "${row.name}"? הבקשה תישלח מיד לכל הרשויות שלו.`,
            label: row.isHeld ? 'אישור הרצה' : 'הרצה עכשיו',
            theme: 'warning'
        });
        if (!ok) return;
        this.loading = true;
        try {
            const o = await runNow({ scheduleId: row.id });
            if (o.bulkId) {
                this.toast('נשלח: ' + o.message, 'success');
            } else {
                this.toast(o.message, 'error');
            }
            this.selectedId = row.id;
            await this.refresh();
        } finally {
            this.loading = false;
        }
    }

    // ---------- פרטים ----------

    async loadDetail(id) {
        this.detail = await getDetail({ scheduleId: id });
    }

    get detailCases() {
        if (!this.detail || !this.detail.cases) return [];
        return this.detail.cases.map((c) => ({
            ...c,
            url: '/' + c.id,
            sendText: c.sendAt ? new Date(c.sendAt).toLocaleString('he-IL', DT) : '—'
        }));
    }

    get hasCases() {
        return this.detailCases.length > 0;
    }

    get casesCount() {
        return this.detailCases.length;
    }

    get detailHistory() {
        if (!this.detail) return [];
        return this.detail.history.map((h) => ({
            ...h,
            url: '/' + h.id,
            createdText: new Date(h.createdDate).toLocaleString('he-IL', DT)
        }));
    }

    get hasHistory() {
        return this.detailHistory.length > 0;
    }

    get detailFiles() {
        return this.detail ? this.detail.files : [];
    }

    get hasDetailFiles() {
        return this.detailFiles.length > 0;
    }

    closeDetail() {
        this.selectedId = null;
        this.detail = null;
        this.dry = null;
    }

    async runDry(id) {
        this.loading = true;
        this.dry = null;
        try {
            const d = await dryRun({ scheduleId: id || this.selectedId });
            const p = d.preview || {};
            this.dry = {
                ...d,
                runAtText: d.runAt ? new Date(d.runAt).toLocaleString('he-IL', DT) : 'עכשיו',
                recipients: p.recipients ? p.recipients.length : 0,
                missing: p.missing ? p.missing.length : 0,
                missingNames: p.missing ? p.missing.map((m) => m.name).join(', ') : '',
                noAddressNames: d.noAddress ? d.noAddress.join(', ') : '',
                subject: p.subject,
                sampleAuthority: p.sampleAuthority,
                sampleTo: p.sampleTo,
                sampleHtml: p.sampleHtml,
                fromAddress: p.fromAddress
            };
        } catch (e) {
            this.toast(errorText(e), 'error');
        } finally {
            this.loading = false;
        }
    }

    handleDry() {
        this.runDry(this.selectedId);
    }

    // ---------- טופס ----------

    get formOpen() {
        return !!this.form;
    }

    get formTitle() {
        return this.form && this.form.id ? 'עריכת תזמון' : 'תזמון חדש';
    }

    newSchedule() {
        this.form = emptyForm();
        this.form.notifyEmail = this.state ? this.state.userEmail : '';
        this.fixedAccounts = [];
        this.files = [];
        this.searchResults = [];
    }

    openFromDraft(d) {
        const f = emptyForm();
        f.notifyEmail = this.state ? this.state.userEmail : '';
        f.subject = d.subject || '';
        f.body = d.body || '';
        f.detail = d.detail || '';
        f.templateId = d.templateId || '';
        f.bcc = d.bcc !== false;
        f.contentDocumentIds = d.contentDocumentIds || [];
        // ממסך השליחה: סוג התקופה (quarter/half/year) הופך ל"התקופה הקודמת" שמחושבת בכל הרצה; "אחר" נשאר טקסט קבוע
        const unit = { quarter: 'רבעון', half: 'חצי שנה', year: 'שנה' }[d.periodKind];
        if (unit) {
            f.periodMode = 'התקופה הקודמת';
            f.periodUnit = unit;
            f.frequency = { quarter: 'רבעוני', half: 'חצי שנתי', year: 'שנתי' }[d.periodKind];
        } else if (d.period) {
            f.periodMode = 'קבועה';
            f.period = d.period;
        }
        if (d.accountIds && d.accountIds.length) {
            f.selectionMode = FIXED;
            f.accountIds = [...d.accountIds];
        } else if (d.types && d.types.length) {
            f.selectionMode = BY_TYPE;
            f.types = [...d.types];
        }
        f.name = d.subject || '';
        this.form = f;
        this.fixedAccounts = (d.accounts || []).filter((a) => f.accountIds.includes(a.id));
        this.files = [];
    }

    async openEdit(id) {
        const d = await getDetail({ scheduleId: id });
        const f = { ...emptyForm(), ...d.draft };
        f.types = d.draft.types || [];
        f.accountIds = d.draft.accountIds || [];
        f.contentDocumentIds = [];
        f.templateId = f.templateId || '';
        this.form = f;
        this.fixedAccounts = d.accounts || [];
        this.files = d.files || [];
        this.searchResults = [];
    }

    cancelForm() {
        this.form = null;
    }

    handleField(event) {
        const field = event.target.dataset.field;
        const value = event.target.type === 'checkbox' || event.target.type === 'toggle' ? event.target.checked : event.detail.value;
        this.form = { ...this.form, [field]: value };
        if (field === 'frequency' && UNIT_FOR[value]) this.form = { ...this.form, periodUnit: UNIT_FOR[value] };
    }

    get typeOptions() {
        return this.context ? this.context.types : [];
    }

    get templateOptions() {
        const list = this.context ? this.context.templates.map((t) => ({ label: t.label, value: t.value })) : [];
        return [{ label: 'ללא תבנית (נוסח חופשי)', value: '' }, ...list];
    }

    get selectedTemplate() {
        if (!this.context || !this.form || !this.form.templateId) return null;
        return this.context.templates.find((t) => t.value === this.form.templateId);
    }

    get needsDetail() {
        return this.selectedTemplate && this.selectedTemplate.needsDetail;
    }

    get needsPeriod() {
        return this.selectedTemplate && this.selectedTemplate.needsPeriod;
    }

    get nextRunLabel() {
        return this.isRecurring ? 'ההרצה הראשונה (היום בחודש והשעה קובעים את ההמשך)' : 'מועד השליחה';
    }

    get isRecurring() {
        return this.form && this.form.frequency !== ONCE;
    }

    get isFixed() {
        return this.form && this.form.selectionMode === FIXED;
    }

    get isPeriodPrev() {
        return this.form && this.form.periodMode === 'התקופה הקודמת';
    }

    get isPeriodFixed() {
        return this.form && this.form.periodMode === 'קבועה';
    }

    /** דוגמה: מה ייכתב בתקופה בשלוש ההרצות הבאות. */
    get periodExamples() {
        if (!this.form || !this.isPeriodPrev || !this.form.nextRun) return '';
        const first = new Date(this.form.nextRun);
        const step = { 'חודשי': 1, 'רבעוני': 3, 'חצי שנתי': 6, 'שנתי': 12 }[this.form.frequency] || 0;
        const out = [];
        for (let i = 0; i < (step ? 3 : 1); i++) {
            const d = new Date(first.getFullYear(), first.getMonth() + i * step, first.getDate());
            out.push(`${fmtDate(d)}: ${previousPeriod(this.form.periodUnit, d)}`);
        }
        return out.join(' · ');
    }

    get recurrenceHint() {
        if (!this.form || !this.isRecurring || !this.form.nextRun) return '';
        const d = new Date(this.form.nextRun);
        const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
        return `יישלח ב-${d.getDate()} בחודש בשעה ${time}, ${this.form.frequency}, החל מ-${fmtDate(d)}.`;
    }

    get maxPlaceholder() {
        return this.state ? String(this.state.defaultMax) : '300';
    }

    get fixedCount() {
        return this.fixedAccounts.length;
    }

    get hasFixed() {
        return this.fixedAccounts.length > 0;
    }

    handleSearchText(event) {
        this.searchText = event.detail.value;
    }

    async doSearch() {
        if (!this.searchText || this.searchText.trim().length < 2) {
            this.toast('הקלד/י לפחות שתי אותיות משם הרשות.', 'info');
            return;
        }
        try {
            const res = await searchAuthorities({ types: null, nameQuery: this.searchText, onlyWithEmail: false });
            const chosen = new Set(this.form.accountIds);
            this.searchResults = res.slice(0, 50).map((a) => ({ ...a, chosen: chosen.has(a.id) }));
        } catch (e) {
            this.toast(errorText(e), 'error');
        }
    }

    handleSearchKey(event) {
        if (event.key === 'Enter') this.doSearch();
    }

    addAccount(event) {
        const id = event.currentTarget.dataset.id;
        const a = this.searchResults.find((r) => r.id === id);
        if (!a || this.form.accountIds.includes(id)) return;
        this.fixedAccounts = [...this.fixedAccounts, a];
        this.form = { ...this.form, accountIds: [...this.form.accountIds, id] };
        this.searchResults = this.searchResults.map((r) => (r.id === id ? { ...r, chosen: true } : r));
    }

    removeAccount(event) {
        const id = event.currentTarget.dataset.id;
        this.fixedAccounts = this.fixedAccounts.filter((a) => a.id !== id);
        this.form = { ...this.form, accountIds: this.form.accountIds.filter((x) => x !== id) };
        this.searchResults = this.searchResults.map((r) => (r.id === id ? { ...r, chosen: false } : r));
    }

    async addAllOfType() {
        if (!this.form.types.length) {
            this.toast('בחר/י סוג רשות כדי להוסיף את כל הרשויות שלו לרשימה.', 'info');
            return;
        }
        const res = await searchAuthorities({ types: this.form.types, nameQuery: null, onlyWithEmail: true });
        const have = new Set(this.form.accountIds);
        const add = res.filter((a) => !have.has(a.id));
        this.fixedAccounts = [...this.fixedAccounts, ...add];
        this.form = { ...this.form, accountIds: [...this.form.accountIds, ...add.map((a) => a.id)] };
        this.toast(`נוספו ${add.length} רשויות לרשימה.`, 'success');
    }

    get hasSearchResults() {
        return this.searchResults.length > 0;
    }

    get formFiles() {
        return this.files;
    }

    get hasFormFiles() {
        return this.files.length > 0;
    }

    get pendingFilesText() {
        const n = this.form ? this.form.contentDocumentIds.length : 0;
        return n ? `${n} קבצים מהבקשה יצורפו לתזמון.` : '';
    }

    get canUpload() {
        return this.form && this.form.id;
    }

    async handleUpload() {
        const d = await getDetail({ scheduleId: this.form.id });
        this.files = d.files;
        this.toast('הקובץ צורף לתזמון ויישלח בכל הרצה.', 'success');
    }

    async deleteFile(event) {
        const documentId = event.currentTarget.dataset.id;
        try {
            await removeFile({ scheduleId: this.form.id, documentId });
            this.files = this.files.filter((f) => f.documentId !== documentId);
        } catch (e) {
            this.toast(errorText(e), 'error');
        }
    }

    async save() {
        const inputs = [...this.template.querySelectorAll('.form lightning-input, .form lightning-combobox, .form lightning-textarea')];
        if (!inputs.reduce((ok, el) => el.reportValidity() && ok, true)) return;
        const f = this.form;
        if (f.selectionMode === BY_TYPE && !f.types.length) {
            this.toast('בחר/י לפחות סוג רשות אחד.', 'error');
            return;
        }
        if (f.selectionMode === FIXED && !f.accountIds.length) {
            this.toast('הרשימה הקבועה ריקה.', 'error');
            return;
        }
        this.loading = true;
        try {
            const draft = {
                ...f,
                maxRecipients: f.maxRecipients === '' || f.maxRecipients == null ? null : parseInt(f.maxRecipients, 10),
                templateId: f.templateId || null
            };
            const id = await saveSchedule({ d: draft });
            const wasNew = !f.id;
            this.toast(wasNew ? 'התזמון נשמר. אפשר לצרף קבצים ולהריץ ניסיון.' : 'התזמון עודכן.', 'success');
            this.selectedId = id;
            await this.refresh();
            if (wasNew) {
                await this.openEdit(id);
            } else {
                this.form = null;
            }
            this.dispatchEvent(new CustomEvent('saved', { detail: { id } }));
        } catch (e) {
            this.toast(errorText(e), 'error');
        } finally {
            this.loading = false;
        }
    }

    toast(message, variant) {
        this.dispatchEvent(new ShowToastEvent({ message, variant, mode: variant === 'error' ? 'sticky' : 'dismissible' }));
    }
}
