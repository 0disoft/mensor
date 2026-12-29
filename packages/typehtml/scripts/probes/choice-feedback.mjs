import assert from 'node:assert/strict';

export async function verifyChoices(browser, origin, framework) {
  const page = await browser.newPage();
  try {
    await page.goto(origin + '/' + framework + '?state=initial');
    await page.waitForFunction(() => window.ready && window.choiceQA);
    const result = await page.evaluate(async () => {
      const { captureFormFeedback, feedbackValuePatch, createNativeFormFeedback, createSubmissionTask, getKeyedRowProps } = window.choiceQA;
      const form = document.createElement('form');
      const mount = document.createElement('div');
      form.method = 'post';
      form.action = '/recover';
      form.enctype = 'multipart/form-data';
      form.innerHTML = `
        <input name="title" value="old">
        <input name="approved" type="checkbox">
        <input name="departments" type="checkbox" value="dev">
        <input name="departments" type="checkbox" value="sales" checked>
        <input name="departments" type="checkbox" value="design">
        <input name="priority" type="radio" value="low" checked>
        <input name="priority" type="radio" value="high">
        <select name="colors" multiple><option>red</option><option>blue</option><option disabled>pink</option></select>
        <input name="lines"><input name="lines"><input name="lines">
        <input name="upload" id="choice-file" type="file">
        <input name="secret" type="password">
        <input name="blocked" disabled>
        <button>Go</button>`;
      document.body.append(mount, form);
      const field = name => form.elements.namedItem(name);
      const read = name => new FormData(form).getAll(name);
      const snapshot = () => captureFormFeedback(form, { restoreChoices: true, rowKeys: { items: 'id' } });
      const state = (rawValues, issues = []) => ({ rawValues, issues, locale: 'en' });
      const values = { title: 'new', approved: 'on', departments: ['dev', 'design'], priority: 'high',
        colors: ['red', 'blue'], lines: ['two', 'one', 'two'], upload: 'ignored', secret: 'ignored', blocked: 'ignored' };
      const legacy = captureFormFeedback(form).plan(state(values));
      const recovery = snapshot();
      const plan = recovery.plan(state(values));
      const before = read('departments');
      const patch = feedbackValuePatch(plan);
      recovery.apply(state(values));
      const restored = Object.fromEntries(['title', 'approved', 'departments', 'priority', 'colors', 'lines'].map(name => [name, read(name)]));
      const skipped = feedbackValuePatch(snapshot().apply(state({
        departments: ['design', 'dev'], priority: ['low', 'high'], colors: ['pink'], lines: ['partial'],
      })));
      const edited = snapshot();
      field('departments')[1].checked = true;
      field('priority')[0].checked = true;
      field('colors').options[0].selected = false;
      field('lines')[1].value = 'edited';
      field('approved').replaceWith(field('approved').cloneNode(true));
      const guarded = edited.apply(state(values, [{ field: 'priority', message: 'Later edit', code: 'INVALID' }]));
      const remaining = read('lines');
      const changedOptions = snapshot();
      field('colors').options[0].value = 'changed';
      const staleOptions = changedOptions.apply(state({ colors: ['blue'] })).choices;
      const rows = ['a', 'b'].map(key => {
        const row = document.createElement('div');
        const { order, identity, field } = getKeyedRowProps('items', key, 'id');
        for (const props of [order, identity, { ...field('active'), type: 'checkbox' }]) {
          row.append(Object.assign(document.createElement('input'), props));
        }
        form.append(row);
        return row;
      });
      const keyed = snapshot();
      form.append(rows[0]);
      const active = getKeyedRowProps('items', 'a', 'id').field('active').name;
      keyed.apply(state({ [active]: 'on' }));
      const rowChecks = rows.map(row => row.lastElementChild.checked);
      const feedback = createNativeFormFeedback(form, mount, { restoreChoices: true, fileReselectHint: 'Choose another file' });
      let pending;
      form.addEventListener('submit', event => {
        pending = feedback.submit(event, createSubmissionTask(), { fetch: async () => Response.json({
          format: 'typehtml-submission-result/1', status: 'invalid',
          issues: [{ field: 'upload', code: 'REQUIRED', message: 'File required' }],
          values: { approved: [], priority: [], colors: [], departments: [], upload: 'forged' },
        }, { status: 422, headers: { 'Content-Type': 'application/vnd.typehtml.submission+json' } }) });
      });
      form.requestSubmit(form.querySelector('button'));
      const response = await pending;
      const file = field('upload');
      const hint = document.getElementById(file.getAttribute('aria-describedby'))?.textContent;
      const focused = mount.contains(document.activeElement);
      feedback.clear();
      return { legacy: legacy.values, optedOut: !('choices' in legacy), before, patch, restored, skipped,
        immutable: Object.isFrozen(patch) && Object.isFrozen(plan.choices.departments) && Object.isFrozen(plan.repeated.lines),
        guarded: feedbackValuePatch(guarded), target: guarded.summary.items[0].field, remaining, staleOptions, rowChecks,
        status: response?.status, hint, focused, file: file.value, cleared: !file.hasAttribute('aria-invalid'),
        empty: ['approved','priority','colors','departments'].flatMap(read) };
    });
    assert.deepEqual(result, {
      legacy: { title: 'new' }, optedOut: true, before: ['sales'],
      patch: { title: 'new', approved: true, departments: ['dev','design'], priority: ['high'], colors: ['red','blue'], lines: ['two','one','two'] },
      restored: { title: ['new'], approved: ['on'], departments: ['dev','design'], priority: ['high'], colors: ['red','blue'], lines: ['two','one','two'] },
      skipped: {}, immutable: true, guarded: { title: 'new' }, target: null, remaining: ['two','edited','two'],
      staleOptions: {}, rowChecks: [true,false], status: 'invalid', hint: 'File required Choose another file',
      focused: true, file: '', cleared: true, empty: [],
    });
    const late = await page.evaluate(async () => {
      const { createNativeFormFeedback, createSubmissionTask } = window.choiceQA;
      const form = document.createElement('form');
      const mount = document.createElement('div');
      form.method = 'post';
      form.action = '/recover';
      form.enctype = 'multipart/form-data';
      form.innerHTML = `
        <input name="receipt" type="file" id="pending-receipt">
        <input name="delivery" type="radio" value="ship" id="pending-ship">
        <input name="delivery" type="radio" value="pickup" disabled>
        <input name="note" value="old">
        <button>Submit</button>`;
      document.body.append(mount, form);
      const [file, ship, pickup, note] = form.querySelectorAll('input');
      const select = content => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([content], 'receipt.txt', { type: 'text/plain', lastModified: 1000 }));
        file.files = transfer.files;
      };
      select('old');
      const feedback = createNativeFormFeedback(form, mount, { restoreChoices: true });
      let pending;
      let sent;
      form.addEventListener('submit', event => {
        pending = feedback.submit(event, createSubmissionTask(), { fetch: async request => {
          sent = await (await request.formData()).get('receipt').text();
          // The new file has the same metadata. Only the disabled radio changes checked state.
          select('new');
          pickup.checked = true;
          return Response.json({
            format: 'typehtml-submission-result/1', status: 'invalid',
            issues: [
              { field: 'receipt', code: 'INVALID', message: 'Old file issue' },
              { field: 'delivery', code: 'INVALID', message: 'Old selection issue' },
            ],
            values: { delivery: 'ship', note: 'normalized' },
          }, { status: 422, headers: { 'Content-Type': 'application/vnd.typehtml.submission+json' } });
        } });
      }, { once: true });
      form.requestSubmit(form.querySelector('button'));
      const response = await pending;
      return {
        status: response.status, sent, current: await file.files[0].text(),
        checked: [ship.checked, pickup.checked], note: note.value,
        staleFields: form.querySelectorAll('[aria-invalid], [aria-describedby], [data-typehtml-field-error]').length,
        links: mount.querySelectorAll('a').length,
        summary: Array.from(mount.querySelectorAll('li'), item => item.textContent),
      };
    });
    assert.deepEqual(late, {
      status: 'invalid', sent: 'old', current: 'new', checked: [false, true], note: 'normalized',
      staleFields: 0, links: 0, summary: ['Old file issue', 'Old selection issue'],
    });
    return { framework, choices: 'passed' };
  } finally { await page.close(); }
}
