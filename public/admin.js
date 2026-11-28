// #/admin/ai: the petitioner's details for petitions, and API keys of AI providers for the petition generator. Admins only. A key goes to the server once and is
// never shown again (only its last 4 characters). Drafting with a model is off for now: the keys are only stored.

import { $, $$, view, h, raw, render, api, toast, fullWhen } from './lib.js';

export async function adminAiView() {
  render(view, h`<div class="card"><div class="skel"></div></div>`);
  draw(await api('/api/admin/ai'));
}

const PROFILE = [['name', 'שם'], ['idNumber', 'ת.ז.'], ['address', 'כתובת'], ['phone', 'טלפון'], ['email', 'דוא"ל'],
  ['noun', 'כינוי בעתירה (העותר / העותרת)'], ['bio', 'פסקת "הצדדים" על העותר', true], ['courtFee', 'אגרת עתירה (ש"ח)'], ['costs', 'הוצאות מבוקשות (ש"ח)']];

let lastPrices = null;
let lastHelp = null;
function draw(st) {
  st.profile ||= {};
  // only the page load and a price save return the prices; other saves keep the card as it was
  st.prices = lastPrices = st.prices || lastPrices;
  st.helpImages = lastHelp = st.helpImages ?? lastHelp;
  render(view, h`<div class="card">
      <h1>ניהול</h1>
      <div class="actions">
        <a class="button" href="/sync/admin">עדכון רשימת הממונים (gov.il)</a>
        <a class="button ghost" href="/bridge/admin">טוקנים ל-API (Instinct)</a>
      </div>
      <p class="small muted">רשימת הממונים: מעלים את קובץ האקסל מדף הרשויות ב-gov.il, מריצים הרצת ניסיון, מכריעים בהתאמות ובפערים, ורק אז הרצה אמיתית לסיילספורס.</p>
    </div>
    <div class="card"><h2>פרטי העותר בעתירות</h2>
      <p class="small muted">מופיעים בשער, בפרק הצדדים, בחתימה ובתצהיר. נשמרים בשרת בלבד.</p>
      <form data-profile autocomplete="off">
        ${PROFILE.map(([k, label, big]) => h`<div class="field"><label for="pf-${k}">${label}</label>${big
          ? h`<textarea id="pf-${k}" name="${k}" rows="4">${st.profile[k] || ''}</textarea>`
          : h`<input id="pf-${k}" name="${k}" type="text" value="${st.profile[k] || ''}">`}</div>`)}
        <div class="actions"><button>שמירת הפרטים</button></div>
      </form></div>
    <div class="card"><h2>הנחיות כתיבה קבועות לעתירות</h2>
      <p class="small muted">כל שורה היא הנחיה שהמודל מקבל בכל עתירה, וגוברת על ההנחיות הכלליות. הערות שסומנו "לשמור כהנחיה קבועה" בתיקון טיוטה נוספות לכאן.</p>
      <form data-guidance><textarea name="g" rows="8">${st.guidance || ''}</textarea><div class="actions"><button>שמירת ההנחיות</button></div></form></div>
    ${st.prices ? h`<div class="card"><h2>מחירי המודלים</h2>
      <p class="small muted">דולר למיליון טוקנים (טוקני חשיבה נספרים כפלט), לחישוב העלות של כל בניית עתירה. מחיר של מודל בתצוגה מקדימה אינו סופי: כדאי לבדוק מול מחירון הספק.</p>
      <form data-prices>
        <div class="field"><label for="pr-rate">שער הדולר (₪)</label><input id="pr-rate" name="rate" type="number" step="0.01" value="${st.prices.usdIls}"></div>
        ${Object.entries(st.prices.models).map(([id, p]) => h`<div class="field"><label class="ltr">${id}</label>
          <input name="in:${id}" type="number" step="0.01" value="${p.in}" aria-label="קלט"> קלט · <input name="out:${id}" type="number" step="0.01" value="${p.out}" aria-label="פלט"> פלט</div>`)}
        <div class="actions"><button>שמירת המחירים</button></div></form></div>` : ''}
    <div class="card"><h2>צילומי המדריך</h2>
      <p class="small muted">צילומי המסך של "מדריך" מראים נתונים אמיתיים, ולכן אינם בקוד הפתוח: מעלים אותם כאן (קובצי JPEG בשמות מתיקיית help/, למשל alerts.jpg), והם מוצגים רק למשתמשים מחוברים.
        ${lastHelp != null ? `במסד הנתונים: ${lastHelp}.` : ''}</p>
      <form class="actions" data-help><input type="file" name="f" accept="image/jpeg" multiple><button>העלאה</button></form></div>
    <div class="card"><h2>מפתחות לספקי AI</h2>
      <p class="small muted">המפתחות נשמרים בשרת מוצפנים ואינם מוצגים שוב, רק 4 התווים האחרונים. הם משמשים את מחולל העתירה.</p>
      <label class="check"><input type="checkbox" data-drafting ${st.drafting ? raw('checked') : ''}> ניסוח העתירה בעזרת מודל שפה</label>
      <div class="field"><label>הספק שמנסח</label>
        <label class="check"><input type="radio" name="drafter" value="anthropic" ${st.provider === 'anthropic' ? raw('checked') : ''}> Anthropic (Claude)</label>
        <label class="check"><input type="radio" name="drafter" value="gemini" ${st.provider === 'gemini' ? raw('checked') : ''}> Google Gemini</label></div>
      <form class="actions" data-gmodel autocomplete="off"><label for="g-model" class="small">מודל Gemini</label>
        <input id="g-model" name="m" type="text" dir="ltr" value="${st.geminiModel || ''}"><button class="ghost">שמירה</button></form>
      <div class="small muted">${st.drafting ? 'פעיל: מחולל העתירה שולח לספק שנבחר את פרטי הבקשה, ההתכתבות, מכתבי ההחלטה וחומר המדריך, ומקבל ממנו עובדות, מבחנים ויישום.' : 'כבוי: המפתחות רק נשמרים, ושום ספק לא מופעל.'}</div>
    </div>
    ${st.providers.map((p) => h`<div class="card" data-p="${p.key}">
      <h2>${p.label}</h2>
      <div class="small ${p.set ? '' : 'muted'}">${p.set ? h`מוגדר: <span class="ltr">…${p.last4}</span> · ${p.updatedBy} · ${fullWhen(p.updatedAt)}` : 'לא מוגדר'}</div>
      <form class="actions" data-save autocomplete="off">
        <input type="password" name="key" placeholder="${p.hint}" dir="ltr" autocomplete="off" spellcheck="false" aria-label="מפתח ${p.label}">
        <button>${p.set ? 'החלפה' : 'שמירה'}</button>
        ${p.set ? h`<button type="button" class="ghost" data-remove>מחיקה</button>` : ''}
      </form>
    </div>`)}`);
  $('[data-drafting]', view).addEventListener('change', async (e) => {
    try {
      draw(await api('/api/admin/ai', { method: 'POST', body: { drafting: e.target.checked } }));
      toast(e.target.checked ? 'ניסוח בעזרת מודל הופעל' : 'ניסוח בעזרת מודל כובה');
    } catch (err) {
      toast(err.message, true);
    }
  });
  const setDrafter = async (body, msg) => {
    try {
      draw(await api('/api/admin/ai', { method: 'POST', body }));
      toast(msg);
    } catch (err) {
      toast(err.message, true);
    }
  };
  $$('input[name=drafter]', view).forEach((r) => r.addEventListener('change', () => setDrafter({ provider: r.value }, 'הספק עודכן')));
  $('[data-gmodel]', view).addEventListener('submit', (e) => {
    e.preventDefault();
    setDrafter({ geminiModel: e.target.elements.m.value }, 'המודל עודכן');
  });
  $('[data-prices]', view)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = [...new FormData(e.target)];
    const models = {};
    for (const [k, v] of fd) {
      const m = /^(in|out):(.+)$/.exec(k);
      if (m) (models[m[2]] ||= {})[m[1]] = Number(v);
    }
    setDrafter({ prices: { usdIls: Number(e.target.elements.rate.value), models } }, 'המחירים נשמרו');
  });
  $('[data-guidance]', view).addEventListener('submit', (e) => {
    e.preventDefault();
    setDrafter({ guidance: e.target.elements.g.value }, 'ההנחיות נשמרו');
  });
  $('[data-help]', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = [...e.target.elements.f.files];
    if (!files.length) return toast('לא נבחרו קבצים', true);
    let ok = 0;
    for (const f of files) {
      const res = await fetch(`/api/admin/help-img/${encodeURIComponent(f.name.toLowerCase())}`, {
        method: 'POST', headers: { 'X-FOI': '1', 'Content-Type': 'image/jpeg' }, body: f });
      if (res.ok) ok++;
      else toast(`${f.name}: ${(await res.json().catch(() => ({}))).error || res.status}`, true);
    }
    toast(`הועלו ${ok} מתוך ${files.length}`, ok < files.length);
    draw(await api('/api/admin/ai'));
  });
  $('[data-profile]', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      draw(await api('/api/admin/ai', { method: 'POST', body: { profile: Object.fromEntries(new FormData(e.target)) } }));
      toast('הפרטים נשמרו');
    } catch (err) {
      toast(err.message, true);
    }
  });
  $$('[data-p]', view).forEach((card) => {
    const provider = card.dataset.p;
    $('[data-save]', card).addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = e.target.elements.key;
      const key = input.value.trim();
      if (!key) return toast('לא הוזן מפתח', true);
      try {
        const out = await api('/api/admin/ai', { method: 'POST', body: { provider, key } });
        input.value = '';
        toast(out.warning || 'המפתח נשמר', !!out.warning);
        draw(out);
      } catch (err) {
        toast(err.message, true);
      }
    });
    $('[data-remove]', card)?.addEventListener('click', async () => {
      if (!confirm('למחוק את המפתח?')) return;
      try {
        draw(await api('/api/admin/ai', { method: 'POST', body: { provider, remove: true } }));
        toast('המפתח נמחק');
      } catch (err) {
        toast(err.message, true);
      }
    });
  });
}
