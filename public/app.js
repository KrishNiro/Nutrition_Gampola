(() => {
  'use strict';
  const initialize = () => {
    document.querySelectorAll('[data-progress]').forEach(el => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.progress) || 0))}%`; });
    updateCounts();
    updateSchoolRequirement();
  };
  function setMenu(open) {
    document.body.classList.toggle('menu-open', open);
    const toggle = document.getElementById('menu-toggle');
    if (toggle) { toggle.setAttribute('aria-expanded', String(open)); toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation'); }
    if (open) document.querySelector('.sidebar .nav-link')?.focus();
  }
  function updateCounts() {
    const form = document.getElementById('student-count-form');
    if (!form) return;
    let girls = 0, boys = 0;
    form.querySelectorAll('.count-table tbody tr').forEach(row => {
      const gv = Number(row.querySelector('[data-sex="girls"]')?.value || 0);
      const bv = Number(row.querySelector('[data-sex="boys"]')?.value || 0);
      const g = Number.isFinite(gv) && gv >= 0 ? gv : 0;
      const b = Number.isFinite(bv) && bv >= 0 ? bv : 0;
      girls += g; boys += b;
      const total = row.querySelector('.row-total');
      if (total) total.textContent = (g + b).toLocaleString('en-GB');
    });
    for (const [id, value] of [['girls-total', girls], ['boys-total', boys], ['students-total', girls + boys]]) {
      const el = document.getElementById(id);
      if (el) el.textContent = value.toLocaleString('en-GB');
    }
  }
  function updateSchoolRequirement() {
    const role = document.getElementById('create-user-role');
    const school = document.getElementById('create-user-school');
    if (role && school) school.required = ['teacher','nutrition','finance'].includes(role.value);
  }
  function renumberNutritionRows() {
    document.querySelectorAll('#nutrition-rows .nutrition-row').forEach((row, index) => {
      row.querySelectorAll('[name]').forEach(input => { input.name = input.name.replace(/students\[[^\]]+\]/, `students[${index}]`); });
    });
  }
  document.addEventListener('click', event => {
    if (event.target.closest('#menu-toggle')) { setMenu(!document.body.classList.contains('menu-open')); return; }
    if (event.target.closest('.mobile-close, .menu-backdrop')) { setMenu(false); document.getElementById('menu-toggle')?.focus(); return; }
    const toggle = event.target.closest('[data-password-target]');
    if (toggle) {
      const input = document.getElementById(toggle.dataset.passwordTarget);
      if (!input) return;
      const show = input.type === 'password'; input.type = show ? 'text' : 'password'; toggle.textContent = show ? 'Hide' : 'Show'; toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    }
    const demo = event.target.closest('[data-demo-user]');
    if (demo) {
      const username = document.getElementById('login-username'); const password = document.getElementById('login-password');
      if (username && password) { username.value = demo.dataset.demoUser; password.value = demo.dataset.demoPassword; document.querySelector('.auth-submit')?.focus(); }
    }
    if (event.target.closest('#add-student')) {
      const template = document.getElementById('nutrition-row-template'); const body = document.getElementById('nutrition-rows');
      if (!template || !body) return;
      const fragment = template.content.cloneNode(true); body.append(fragment); renumberNutritionRows(); body.lastElementChild?.querySelector('input')?.focus();
    }
    const remove = event.target.closest('.remove-student');
    if (remove) {
      const body = document.getElementById('nutrition-rows');
      const rows = body?.querySelectorAll('.nutrition-row');
      if (!rows?.length) return;
      if (rows.length === 1) { rows[0].querySelectorAll('input').forEach(i => { i.value = ''; }); rows[0].querySelector('input')?.focus(); }
      else { remove.closest('.nutrition-row')?.remove(); renumberNutritionRows(); }
    }
  });
  document.addEventListener('input', event => { if (event.target.matches('.count-input')) updateCounts(); });
  document.addEventListener('change', event => { if (event.target.id === 'create-user-role') updateSchoolRequirement(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.body.classList.contains('menu-open')) { setMenu(false); document.getElementById('menu-toggle')?.focus(); } });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) { event.preventDefault(); return; }
    if (form.classList.contains('password-form')) {
      const first = form.querySelector('[name="newPassword"]'); const second = form.querySelector('[name="confirmPassword"]');
      if (first && second) { second.setCustomValidity(first.value === second.value ? '' : 'The passwords do not match.'); if (!second.reportValidity()) { event.preventDefault(); return; } }
    }
    if (form.classList.contains('report-form')) {
      if (form.dataset.submitting === 'true') { event.preventDefault(); return; }
      form.dataset.submitting = 'true';
      // Keep the clicked button enabled so its action value is submitted.
      form.querySelectorAll('button[type="submit"]').forEach(button => { button.setAttribute('aria-disabled', 'true'); button.classList.add('is-submitting'); });
    }
  });
  document.addEventListener('input', event => { if (event.target.name === 'confirmPassword') event.target.setCustomValidity(''); });
  document.addEventListener('htmx:responseError', event => {
    if (event.detail?.elt?.id === 'summary-strip') { const warning = document.querySelector('.summary-error'); if (warning) warning.hidden = false; }
  });
  document.addEventListener('htmx:sendError', event => {
    if (event.detail?.elt?.id === 'summary-strip') { const warning = document.querySelector('.summary-error'); if (warning) warning.hidden = false; }
  });
  document.addEventListener('htmx:afterSwap', initialize);
  window.addEventListener('pageshow', () => {
    document.querySelectorAll('.report-form').forEach(form => { delete form.dataset.submitting; form.querySelectorAll('[aria-disabled]').forEach(el => { el.removeAttribute('aria-disabled'); el.classList.remove('is-submitting'); }); });
  });
  initialize();
})();

function updateBmiRows(){document.querySelectorAll(".nutrition-row").forEach(row=>{const h=Number(row.querySelector('[name$="[height]"]')?.value),w=Number(row.querySelector('[name$="[weight]"]')?.value);const out=row.querySelector(".bmi-value");if(out)out.textContent=h>0&&w>0?(w/(h/100)**2).toFixed(2):"—";});}
document.addEventListener("input",updateBmiRows);document.addEventListener("htmx:afterSwap",updateBmiRows);updateBmiRows();
