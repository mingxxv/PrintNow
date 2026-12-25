(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const screens = Array.from(document.querySelectorAll('[data-screen]'));
  const state = {
    screen: 'home',
    jobId: null,
    job: null,
    previewJobId: null,
    copies: 1,
    paper: 'A4',
    pages: '',
    pollTimer: null,
    pollVersion: 0,
    busy: false,
    config: {
      appName: 'Print',
      defaultPaper: 'A4',
      paperSizes: ['A4', 'Letter'],
      maxCopies: 99,
      maxUploadMb: 50,
      maxTextChars: 500000,
    },
    printer: null,
  };

  function showScreen(name) {
    state.screen = name;
    for (const section of screens) {
      section.hidden = section.dataset.screen !== name;
    }
    window.scrollTo(0, 0);
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function clearPolling() {
    state.pollVersion += 1;
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function schedulePoll(delay) {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    const version = state.pollVersion;
    const jobId = state.jobId;
    if (!jobId) return;
    state.pollTimer = setTimeout(() => {
      state.pollTimer = null;
      if (version === state.pollVersion) pollJob(jobId, version);
    }, delay);
  }

  function showError(message, title = 'Something went wrong') {
    clearPolling();
    setText('error-title', title);
    setText('error-message', message);
    showScreen('error');
  }

  function resetToHome() {
    clearPolling();
    state.jobId = null;
    state.job = null;
    state.previewJobId = null;
    state.busy = false;
    state.copies = 1;
    state.pages = '';
    state.paper = state.config.defaultPaper || 'A4';
    const fileInput = $('file-input');
    if (fileInput) fileInput.value = '';
    const textInput = $('text-input');
    if (textInput) textInput.value = '';
    hideTextError();
    resetPrintingErrors();
    hideFormError();
    setPrintButtonBusy(false);
    const previewImg = $('preview-img');
    if (previewImg) {
      previewImg.removeAttribute('src');
      previewImg.alt = 'Preview of the first page';
    }
    showScreen('home');
    refreshStatus();
  }

  function resetPrintingErrors() {
    const error = $('printing-error');
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }
    const cancel = $('cancel-btn');
    if (cancel) {
      cancel.disabled = false;
      cancel.hidden = false;
    }
  }

  function hideFormError() {
    const el = $('form-error');
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
  }

  function showFormError(message) {
    const el = $('form-error');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function hideTextError() {
    const el = $('text-error');
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
  }

  function showTextError(message) {
    const el = $('text-error');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function setPrintButtonBusy(busy) {
    const button = $('print-btn');
    if (!button) return;
    button.disabled = busy;
    button.textContent = busy ? 'Sending…' : 'Print';
  }

  async function readError(response, fallback) {
    try {
      const data = await response.json();
      if (data && data.error && data.error.message) return data.error.message;
    } catch {
      // Use the fallback below.
    }
    return fallback || 'Something went wrong. Please try again.';
  }

  function updatePrinter(printer) {
    if (!printer) return;
    state.printer = printer;
    const chip = $('printer-chip');
    const text = $('printer-chip-text');
    if (chip) chip.dataset.state = printer.state || 'unknown';
    if (text) text.textContent = printer.label || (printer.ready ? 'Printer ready' : 'Printer not available');
  }

  async function refreshStatus() {
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      if (!response.ok) throw new Error('status request failed');
      const data = await response.json();
      if (data.config) {
        state.config = { ...state.config, ...data.config };
        if (!state.config.paperSizes.includes(state.paper)) {
          state.paper = state.config.defaultPaper || state.config.paperSizes[0] || 'A4';
        }
      }
      updatePrinter(data.printer);
    } catch {
      updatePrinter({
        state: 'unavailable',
        ready: false,
        label: 'Printer not available',
        message: 'The printer is not available right now.',
      });
    }
  }

  function validateFile(file) {
    const name = (file.name || '').toLowerCase();
    if (!name.endsWith('.pdf') && !name.endsWith('.docx')) {
      return 'Please choose a PDF or Word document (.docx).';
    }
    if (file.size > state.config.maxUploadMb * 1024 * 1024) {
      return `That file is too large. The limit is ${state.config.maxUploadMb} MB.`;
    }
    return null;
  }

  function showPreparing(kind, name) {
    clearPolling();
    resetPrintingErrors();
    hideFormError();
    setText(
      'preparing-title',
      kind === 'docx' ? 'Getting your Word document ready…' : 'Getting your document ready…',
    );
    setText('preparing-detail', name || 'This will only take a moment.');
    showScreen('preparing');
  }

  async function uploadFile(file) {
    if (state.busy) return;
    const message = validateFile(file);
    if (message) {
      showError(message);
      return;
    }
    state.busy = true;
    state.jobId = null;
    state.job = null;
    state.previewJobId = null;
    showPreparing('file', file.name);

    const form = new FormData();
    form.append('file', file);
    try {
      const response = await fetch('/api/jobs', { method: 'POST', body: form, cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error?.message || 'That file could not be uploaded. Try again.');
      }
      state.jobId = data.job.id;
      state.job = data.job;
      state.busy = false;
      handleJob(data.job);
    } catch (error) {
      state.busy = false;
      showError(error.message || 'That file could not be uploaded. Try again.');
    }
  }

  async function submitText() {
    if (state.busy) return;
    hideTextError();
    const text = $('text-input').value;
    if (!text.trim()) {
      showTextError('Type or paste some text first.');
      return;
    }
    if (text.length > state.config.maxTextChars) {
      showTextError('That text is too long. Try printing it in smaller parts.');
      return;
    }
    state.busy = true;
    state.jobId = null;
    state.job = null;
    state.previewJobId = null;
    showPreparing('text', 'Turning your text into a document…');
    try {
      const response = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error?.message || 'That text could not be prepared. Try again.');
      }
      state.jobId = data.job.id;
      state.job = data.job;
      state.busy = false;
      handleJob(data.job);
    } catch (error) {
      state.busy = false;
      showError(error.message || 'That text could not be prepared. Try again.');
    }
  }

  function handleJob(job) {
    if (!job) return;
    state.job = job;
    if (job.state === 'preparing') {
      showScreen('preparing');
      schedulePoll(650);
      return;
    }
    if (job.state === 'ready') {
      renderPreview(job);
      showScreen('preview');
      return;
    }
    if (job.state === 'printing') {
      showPrinting(job);
      showScreen('printing');
      schedulePoll(1200);
      return;
    }
    if (job.state === 'done') {
      clearPolling();
      showScreen('done');
      return;
    }
    if (job.state === 'canceled') {
      showError('No problem. Start again when you are ready.', 'Printing canceled');
      return;
    }
    if (job.state === 'error') {
      const message = job.error?.message || 'Something went wrong. Please try again.';
      showError(message);
      return;
    }
    showError('Something went wrong. Please start again.');
  }

  async function pollJob(jobId, version) {
    if (version !== state.pollVersion) return;
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (version !== state.pollVersion) return;
      if (!response.ok) {
        if (response.status === 404) {
          showError('This document is no longer available. Please start again.');
        } else {
          showError(data.error?.message || 'We could not check on this document. Please try again.');
        }
        return;
      }
      if (data.printer) updatePrinter(data.printer);
      handleJob(data.job);
    } catch {
      if (version !== state.pollVersion) return;
      showError('We could not reach the app. Make sure you are on the home Wi-Fi and try again.');
    }
  }

  function populatePaperSelect() {
    const select = $('paper-select');
    if (!select) return;
    const sizes = state.config.paperSizes?.length ? state.config.paperSizes : ['A4', 'Letter'];
    const wanted = sizes.includes(state.paper) ? state.paper : (state.config.defaultPaper || sizes[0]);
    select.replaceChildren();
    for (const size of sizes) {
      const option = document.createElement('option');
      option.value = size;
      option.textContent = size === 'Letter' ? 'Letter (US)' : size;
      select.append(option);
    }
    select.value = wanted;
    state.paper = wanted;
  }

  function renderPreview(job) {
    const firstTime = state.previewJobId !== job.id;
    if (firstTime) {
      state.previewJobId = job.id;
      state.copies = 1;
      state.paper = state.config.defaultPaper || 'A4';
      state.pages = '';
      const details = $('more-options');
      if (details) details.open = false;
    }
    setText('doc-name', job.name || 'Document');
    const pageCount = Number(job.pages) || 0;
    setText('doc-pages', `${pageCount} ${pageCount === 1 ? 'page' : 'pages'}`);
    const img = $('preview-img');
    if (img) {
      img.src = `${job.previewUrl}?t=${Date.now()}`;
      img.alt = `First page of ${job.name || 'your document'}`;
    }
    setText('copies-value', String(state.copies));
    populatePaperSelect();
    const pagesInput = $('pages-input');
    if (pagesInput) pagesInput.value = state.pages;
    hideFormError();
    setPrintButtonBusy(false);
  }

  function showPrinting(job) {
    const print = job.print || {};
    const title = $('printing-title');
    const detail = $('printing-detail');
    const cancel = $('cancel-btn');
    const error = $('printing-error');
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }

    if (print.state === 'sending') {
      if (title) title.textContent = 'Sending…';
      if (detail) detail.textContent = 'Sending your document to the printer.';
    } else if (print.waiting) {
      if (title) title.textContent = 'Waiting for the printer…';
      if (detail) detail.textContent = 'Turn on the printer and it will print automatically.';
    } else {
      if (title) title.textContent = 'Printing…';
      if (detail) detail.textContent = 'Your document is on its way.';
    }

    if (cancel) {
      cancel.disabled = !job.cancelAvailable;
      cancel.hidden = !job.cancelAvailable;
    }
  }

  function changeCopies(delta) {
    const max = Math.max(1, Number(state.config.maxCopies) || 99);
    const next = Math.min(max, Math.max(1, state.copies + delta));
    state.copies = next;
    setText('copies-value', String(next));
  }

  async function startPrint() {
    if (!state.jobId || state.screen !== 'preview' || state.busy) return;
    hideFormError();
    state.busy = true;
    setPrintButtonBusy(true);
    const payload = {
      copies: state.copies,
      paper: state.paper,
      pages: $('pages-input')?.value.trim() || 'all',
    };
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(state.jobId)}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 404 || response.status === 410) {
          throw new Error(data.error?.message || 'This document is no longer available. Please start again.');
        }
        throw new Error(data.error?.message || 'Something went wrong. Please try again.');
      }
      state.busy = false;
      setPrintButtonBusy(false);
      handleJob(data.job);
    } catch (error) {
      state.busy = false;
      setPrintButtonBusy(false);
      if (state.screen === 'preview') {
        showFormError(error.message || 'Something went wrong. Please try again.');
        refreshStatus();
      } else {
        showError(error.message || 'Something went wrong. Please try again.');
      }
    }
  }

  async function cancelPrint() {
    if (!state.jobId) return;
    const cancel = $('cancel-btn');
    const error = $('printing-error');
    if (cancel) cancel.disabled = true;
    if (error) error.hidden = true;
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(state.jobId)}/cancel`, {
        method: 'POST',
        cache: 'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error?.message || 'We could not cancel the print job. It may have already finished.');
      }
      state.job = data.job;
      clearPolling();
      showError('No problem. Start again when you are ready.', 'Printing canceled');
    } catch (err) {
      if (cancel) cancel.disabled = false;
      if (error) {
        error.textContent = err.message || 'We could not cancel the print job.';
        error.hidden = false;
      }
    }
  }

  function bind() {
    $('choose-file-btn')?.addEventListener('click', () => $('file-input')?.click());
    $('file-input')?.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) uploadFile(file);
    });

    $('open-text-btn')?.addEventListener('click', () => {
      hideTextError();
      showScreen('text');
      $('text-input')?.focus();
    });
    $('text-back-btn')?.addEventListener('click', resetToHome);
    $('text-input')?.addEventListener('input', hideTextError);
    $('text-continue-btn')?.addEventListener('click', submitText);

    $('preview-back-btn')?.addEventListener('click', resetToHome);
    $('copies-minus')?.addEventListener('click', () => changeCopies(-1));
    $('copies-plus')?.addEventListener('click', () => changeCopies(1));
    $('paper-select')?.addEventListener('change', (event) => {
      state.paper = event.target.value;
    });
    $('pages-input')?.addEventListener('input', () => hideFormError());
    $('pages-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        startPrint();
      }
    });
    $('print-btn')?.addEventListener('click', startPrint);
    $('cancel-btn')?.addEventListener('click', cancelPrint);

    $('another-btn')?.addEventListener('click', resetToHome);
    $('retry-btn')?.addEventListener('click', resetToHome);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.screen === 'home') refreshStatus();
    });
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // The app still works without a service worker; it is only needed for installation/offline fallback.
      });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  function init() {
    bind();
    registerServiceWorker();
    refreshStatus();
    setInterval(() => {
      if (state.screen === 'home' && !document.hidden) refreshStatus();
    }, 30000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
