// A request's correspondence out of the app: Markdown (a file download), print views for "Save as PDF" (the browser
// lays Hebrew RTL out properly, the Salesforce PDF engine doesn't), and "מידע לעם" (odata.org.il) by the upload API or
// by email. All of it is the org's own logic (HtlCaseExportService, HtlOdataSend) through HtlWorkspaceApi.

import { $, $$, view, h, raw, render, api, apex, checked, size, toast, openSheet, sanitize, fullWhen, dateOnly, status } from './lib.js';

export async function downloadMarkdown(caseId) {
  toast('מכין Markdown…');
  try {
    const r = await apex('export', { caseId });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' }));
    a.download = r.fileName || 'request.md';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) {
    toast(e.message, true);
  }
}

// Print views, then the browser's print dialog ("Save as PDF": the browser lays Hebrew RTL out properly, on a phone too):
//   #/print/<caseId>                   the whole family's correspondence, oldest first, every message with its full body
//   #/print/<caseId>/request           the request alone (the first mail we sent on the root, or the draft's text)
//   #/print/<caseId>/mail/<emailId>    one message
// The bodies come from /api/case/:id/correspondence (EmailMessage as the signed-in user); HTML is sanitized (no
// scripts, styles, images or forms) and printed inline, not in a frame, so long mails break across pages.
export async function printView(caseId, mode = '', emailId = '') {
  render(view, h`<div class="card"><div class="skel"></div></div>`);
  const r = await api(`/api/case/${encodeURIComponent(caseId)}/correspondence`);
  const x = r.header || {};
  let msgs = r.messages || [];
  let title = 'כל ההתכתבות';
  let requestOnly = false;
  if (mode === 'request') {
    requestOnly = true;
    title = 'הבקשה';
    msgs = r.request?.messageId ? msgs.filter((m) => m.id === r.request.messageId) : [];
  } else if (mode === 'mail') {
    msgs = msgs.filter((m) => m.id === emailId);
    title = 'הודעה';
  }
  const kv = [['רשות', x.authority], ['ממונה', x.commissioner], ['תאריך הבקשה', dateOnly(x.requestDate)], ['אסמכתא ברשות', x.authorityRef],
    ...(requestOnly ? [] : [['סטטוס', status(x.status)], ['מועד לפי החוק', dateOnly(x.legalDeadline)], ['הודעות', msgs.length]])]
    .filter(([, v]) => v !== undefined && v !== null && v !== '');
  document.title = `${title} ${x.caseNumber || ''} ${x.subject || ''}`.trim();
  const draftText = requestOnly && !msgs.length ? (r.request?.text || '') : null;
  render(view, h`<div class="print-doc">
    <div class="actions no-print"><button data-print>הדפסה / שמירה כ-PDF</button><a class="button ghost" href="#/case/${caseId}">חזרה לבקשה</a></div>
    <div class="small muted">${title}</div>
    <h1>${x.subject || '(ללא נושא)'} <span class="ltr small muted">#${x.caseNumber || ''}</span></h1>
    <dl class="kv">${kv.map(([k, v]) => h`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
    ${r.truncated && !requestOnly ? h`<div class="note no-print">מוצגות 100 ההודעות הראשונות בלבד.</div>` : ''}
    ${draftText !== null ? h`<article class="print-msg"><div class="small muted">${r.request?.draft ? 'טיוטה, עוד לא נשלחה לרשות' : 'נוסח הבקשה כפי שנשמר בתיק (המייל שבו נשלחה הבקשה לא נמצא בתיק)'}</div>
      ${draftText ? h`<pre class="plain print-body" dir="auto">${draftText}</pre>` : h`<div class="note">אין נוסח לבקשה.</div>`}</article>` : ''}
    ${!msgs.length && draftText === null ? h`<div class="note">אין הודעות להצגה.</div>` : ''}
    ${msgs.map((m) => h`<article class="print-msg">
      <div class="small muted">${requestOnly ? '' : `${m.index}. `}<b>${m.sent ? 'נשלח' : 'התקבל'}</b> · ${fullWhen(m.date)}${m.caseNumber ? h` · <span class="ltr">#${m.caseNumber}</span>` : ''}${m.docType ? ` · ${m.docType}` : ''}</div>
      <h2>${m.subject || '(ללא נושא)'}</h2>
      <div class="small">מאת: ${m.fromName && m.fromName !== m.fromAddress ? `${m.fromName} ` : ''}<span class="ltr">${m.fromAddress || ''}</span></div>
      ${m.to ? h`<div class="small">אל: <span class="ltr">${m.to}</span></div>` : ''}
      ${m.cc ? h`<div class="small">עותק: <span class="ltr">${m.cc}</span></div>` : ''}
      ${m.files?.length ? h`<div class="small">קבצים מצורפים: ${m.files.join(' · ')}</div>` : ''}
      ${m.html ? h`<div class="print-body mail-html" dir="rtl">${raw(sanitize(m.html))}</div>` : h`<pre class="plain print-body" dir="auto">${m.text || '(ריק)'}</pre>`}
    </article>`)}
  </div>`);
  $('[data-print]', view).addEventListener('click', () => window.print());
  setTimeout(() => window.print(), 400);
}

// "מידע לעם": pick files (and the authority's last message as a PDF), then upload through the API or send by email
export async function openOdata(caseId, onDone) {
  const panel = openSheet('מידע לעם', h`<div data-body class="small muted">טוען…</div>`, h`<button data-go disabled>העלאה</button><button class="ghost" data-cancel>ביטול</button>`);
  $('[data-cancel]', panel).addEventListener('click', () => history.back());
  let ctx;
  try {
    ctx = await apex('odataLoad', { caseId });
  } catch (e) {
    return render($('[data-body]', panel), h`<div class="note bad">${e.message}</div>`);
  }
  const canApi = !!ctx.org;
  const canMail = !!ctx.toAddress;
  render($('[data-body]', panel), h`
    ${(ctx.warnings || []).map((w) => h`<div class="note">${w}</div>`)}
    ${ctx.sentAt ? h`<div class="note ok">נשלח כבר ב-${new Date(ctx.sentAt).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })}${ctx.datasetId ? '. קבצים חדשים יתווספו לדאטהסט הקיים.' : ''}</div>` : ''}
    <div class="field"><label for="o-subj">כותרת</label><input id="o-subj" type="text" data-subject value="${ctx.subject || ''}"></div>
    <div class="field"><label>קבצים</label>${ctx.files?.length ? ctx.files.map((f) => h`<label class="check"><input type="checkbox" data-v="${f.versionId}" ${checked(f.preselected)}> <span>${f.title}${f.extension ? `.${f.extension}` : ''}</span> <span class="small muted">${f.sizeLabel || size(f.size)} · ${f.source || ''}</span></label>`) : h`<div class="small muted">אין קבצים בתיק</div>`}</div>
    ${ctx.messages?.length ? h`<div class="field"><label for="o-msg">הודעה כ-PDF</label><select id="o-msg" data-msg>
      <option value="">בלי</option>${ctx.messages.map((m) => h`<option value="${m.id}" ${ctx.suggestMessagePdf && m.id === ctx.messageId ? raw('selected') : ''}>${m.label}</option>`)}</select>
      ${ctx.suggestMessagePdf ? h`<div class="small muted">אין קובץ מענה בתיק, כנראה שהמענה כתוב בגוף ההודעה: מומלץ לצרף אותה כ-PDF.</div>` : ''}</div>` : ''}
    <div class="field"><label>אופן השליחה</label>
      <label class="check"><input type="radio" name="o-how" value="api" ${checked(canApi)} ${canApi ? '' : raw('disabled')}> העלאה ישירה לאתר (API)${ctx.org ? h` <span class="small muted">· ארגון: ${ctx.org}</span>` : h` <span class="small muted">(חסר ODATA-ORG בכרטיס המשתמש)</span>`}</label>
      <label class="check"><input type="radio" name="o-how" value="mail" ${checked(!canApi && canMail)} ${canMail ? '' : raw('disabled')}> במייל לתיבה הייעודית${ctx.toAddress ? h` <span class="small muted ltr">${ctx.toAddress}</span>` : ''}</label></div>
    <div data-apiopts ${canApi ? '' : raw('hidden')}>
      <label class="check"><input type="checkbox" data-public> פרסום פומבי <span class="small muted">(ברירת המחדל: פרטי. פומבי רק אחרי בדיקה שאין בקבצים פרטים אישיים)</span></label>
      <div class="field"><label for="o-notes">תיאור הדאטהסט (לא חובה)</label><textarea id="o-notes" rows="3" data-notes></textarea></div>
    </div>`);
  const go = $('[data-go]', panel);
  const how = () => $('input[name=o-how]:checked', panel)?.value;
  const sync = () => {
    $('[data-apiopts]', panel).hidden = how() !== 'api';
    go.textContent = how() === 'mail' ? 'שליחה במייל' : 'העלאה';
    go.disabled = !how();
  };
  $$('input[name=o-how]', panel).forEach((r) => r.addEventListener('change', sync));
  sync();
  go.addEventListener('click', async () => {
    const versionIds = $$('[data-v]:checked', panel).map((i) => i.dataset.v);
    const messageId = $('[data-msg]', panel)?.value || null;
    const subject = $('[data-subject]', panel).value.trim();
    if (!subject) return toast('חסרה כותרת', true);
    if (!versionIds.length && !messageId) return toast('לא נבחרו קבצים', true);
    const isPublic = how() === 'api' && $('[data-public]', panel).checked;
    if (isPublic && !confirm('לפרסם את הקבצים באופן פומבי באתר מידע לעם?')) return;
    go.disabled = true;
    go.textContent = 'שולח…';
    try {
      if (how() === 'mail') {
        await apex('odataSend', { caseId, versionIds, subject, messageId });
        toast('נשלח למידע לעם במייל');
      } else {
        const { nonce } = await apex('odataPrepare', { caseId, versionIds, subject, messageId, isPublic, notes: $('[data-notes]', panel).value });
        const r = await apex('odataUpload', { caseId, nonce });
        if (r.error) throw new Error(r.error);
        toast(`הועלו ${r.files} קבצים${r.isPrivate ? ' (פרטי)' : ''}`);
        if (r.datasetUrl) window.open(r.datasetUrl, '_blank', 'noopener');
      }
      history.back();
      onDone?.();
    } catch (e) {
      toast(e.message, true);
      sync();
    }
  });
}
