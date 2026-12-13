const form = document.querySelector('#vault-form');
const modes = document.querySelector('#modes');
const fileInput = document.querySelector('#file');
const dropzone = document.querySelector('#dropzone');
const fileName = document.querySelector('#file-name');
const fileHint = document.querySelector('#file-hint');
const browse = document.querySelector('#browse');
const passphrase = document.querySelector('#passphrase');
const confirmation = document.querySelector('#confirmation');
const confirmationField = document.querySelector('#confirmation-field');
const reveal = document.querySelector('#reveal');
const submit = document.querySelector('#submit');
const submitLabel = document.querySelector('#submit-label');
const spinner = document.querySelector('#spinner');
const arrow = document.querySelector('#arrow');
const errorMessage = document.querySelector('#error');
const announcement = document.querySelector('#announcement');
const result = document.querySelector('#result');
const resultName = document.querySelector('#result-name');
const download = document.querySelector('#download');
const activityState = document.querySelector('#activity-state');
const activityLog = document.querySelector('#activity-log');
const activityEmpty = document.querySelector('#activity-empty');
const activityChunks = document.querySelector('#activity-chunks');
const activityBytes = document.querySelector('#activity-bytes');
const activityJump = document.querySelector('#activity-jump');
const activityType = 'application/vnd.keyvault.activity';

const labels = {
  encrypt: { action: 'Encrypt', busy: 'Encrypting', description: 'Create a passphrase-protected .enc copy.' },
  decrypt: { action: 'Decrypt', busy: 'Decrypting', description: 'Recover the contents of a keyvault file.' },
};

let mode = 'encrypt';
let file = null;
let objectUrl = null;
let activityStarted = 0;
let operationController = null;

function fileSize(bytes) {
  if (bytes < 1024) return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length);
  return `${(bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit - 1]}`;
}

function clearResult() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  download.removeAttribute('href');
  result.hidden = true;
  announcement.textContent = '';
}

function setActivity(state) {
  activityState.dataset.state = state.toLowerCase();
  activityState.textContent = state;
}

function clearActivity() {
  activityLog.replaceChildren();
  activityEmpty.hidden = false;
  activityChunks.textContent = '0';
  activityBytes.textContent = '0 bytes';
  setActivity('Idle');
}

function addActivity(title, detail, kind = 'stage') {
  const console = activityLog.parentElement;
  const atEnd = console.scrollHeight - console.scrollTop - console.clientHeight < 24;
  const row = document.createElement('li');
  row.dataset.kind = kind;
  const copy = document.createElement('span');
  const label = document.createElement('strong');
  label.textContent = title;
  const description = document.createElement('span');
  description.textContent = detail;
  copy.append(label, description);
  const elapsed = document.createElement('span');
  elapsed.className = 'activity-time';
  elapsed.textContent = `${((performance.now() - activityStarted) / 1000).toFixed(1)}s`;
  elapsed.setAttribute('aria-hidden', 'true');
  row.append(copy, elapsed);
  activityEmpty.hidden = true;
  activityLog.append(row);
  if (activityLog.children.length > 80) activityLog.querySelector('[data-kind="chunk"]')?.remove();
  if (atEnd) console.scrollTop = console.scrollHeight;
}

const stages = {
  'header-validated': ['Header parsed', 'Format and Argon2id parameters accepted.'],
  'parameters-generated': ['Salt and nonces generated', 'The operation uses a fresh salt and separate wrapping and stream nonces.'],
  'deriving-kek': ['Deriving the KEK', 'Argon2id derives the key encryption key from the passphrase and per-file salt.'],
  'kek-derived': ['KEK derived', 'The key encryption key is ready.'],
  'dek-generated': ['DEK generated', 'The file gets a fresh random 256-bit data encryption key.'],
  'dek-wrapped': ['DEK wrapped', 'AES-256-GCM protects the data key with the KEK.'],
  'dek-unwrapped': ['DEK authenticated and unwrapped', 'AES-256-GCM verified the key wrap and recovered the data key.'],
  'stream-started': ['AES-256-GCM stream started', 'The data encryption key processes 64 KiB records.'],
};

function count(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid activity count');
  return Number(value);
}

function showProgress(event, fields) {
  if (fields.length === 0 && Object.hasOwn(stages, event)) {
    addActivity(...stages[event]);
    return;
  }
  if (fields.length !== 3 || (event !== 'record' && event !== 'final-record')) throw new Error('Invalid activity event');
  const [number, size, total] = fields.map(count);
  activityChunks.textContent = number.toLocaleString();
  activityBytes.textContent = fileSize(total);
  if (event === 'final-record') {
    const action = mode === 'encrypt' ? 'Authentication tag written' : 'Authentication tag verified';
    addActivity('Final chunk', `${action} · ${fileSize(size)} of file data`, 'final');
  } else {
    const action = mode === 'encrypt' ? 'encrypted' : 'authenticated';
    addActivity(`Chunk ${number.toLocaleString()} ${action}`, `${fileSize(size)} · ${fileSize(total)} total`, 'chunk');
  }
}

function readDownload(reader, first, expected) {
  let received = first.length;
  if (received > expected) throw new Error('Unexpected download data');
  const stream = new ReadableStream({
    start(controller) {
      if (first.length) controller.enqueue(first);
    },
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        if (received !== expected) throw new Error('Incomplete download');
        controller.close();
        return;
      }
      received += value.length;
      if (received > expected) throw new Error('Unexpected download data');
      controller.enqueue(value);
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/octet-stream' } }).blob();
}

async function readActivity(response) {
  if (response.headers.get('content-type') !== activityType || !response.body) throw new Error('Missing activity stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Missing operation result');
      let offset = 0;
      while (offset < value.length) {
        const end = value.indexOf(10, offset);
        pending += decoder.decode(value.subarray(offset, end === -1 ? value.length : end), { stream: end === -1 });
        if (pending.length > 1024) throw new Error('Invalid activity message');
        if (end === -1) break;
        const [event, ...fields] = pending.split('\t');
        pending = '';
        offset = end + 1;
        if (event === 'error' && fields.length === 1 && fields[0]) return { error: fields[0] };
        if (event === 'ready') {
          if (fields.length !== 1) throw new Error('Invalid download size');
          const expected = count(fields[0]);
          setActivity('Transferring');
          addActivity('Output finalized', 'Receiving the completed file.', 'final');
          return { blob: await readDownload(reader, value.subarray(offset), expected) };
        }
        showProgress(event, fields);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function failActivity(message) {
  setActivity('Failed');
  addActivity('Operation stopped', message, 'failure');
  showError(message);
}

function clearError() {
  errorMessage.hidden = true;
  errorMessage.textContent = '';
  for (const field of [fileInput, passphrase, confirmation]) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-errormessage');
  }
}

function showError(message, field) {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
  if (field) {
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', 'error');
    field.focus();
  }
}

function selectFile(selected) {
  file = selected;
  clearResult();
  clearError();
  clearActivity();
  dropzone.classList.toggle('selected', Boolean(file));
  fileName.textContent = file ? file.name : 'Choose a file';
  fileName.title = file?.name ?? '';
  fileHint.textContent = file ? fileSize(file.size) : 'or drop it here';
  browse.textContent = file ? 'Change file' : 'Browse files';
  announcement.textContent = file ? `Selected ${file.name}` : '';
}

function showPassphrase(visible) {
  passphrase.type = visible ? 'text' : 'password';
  reveal.firstChild.textContent = visible ? 'Hide' : 'Show';
}

function clearPassphrases() {
  passphrase.value = '';
  confirmation.value = '';
  showPassphrase(false);
}

function setBusy(busy) {
  for (const field of [modes, fileInput, passphrase, reveal, submit]) field.disabled = busy;
  confirmation.disabled = busy || mode === 'decrypt';
  submitLabel.textContent = busy ? `${labels[mode].busy}…` : `${labels[mode].action} file`;
  spinner.hidden = !busy;
  arrow.hidden = busy;
  activityJump.hidden = !busy;
}

function suggestedName() {
  if (mode === 'encrypt') return `${file.name}.enc`;
  if (/^.+\.enc$/i.test(file.name)) return file.name.slice(0, -4);
  return `${file.name}.decrypted`;
}

modes.addEventListener('change', (event) => {
  mode = event.target.value;
  clearPassphrases();
  clearError();
  clearResult();
  clearActivity();
  const decrypting = mode === 'decrypt';
  confirmationField.hidden = decrypting;
  confirmation.disabled = decrypting;
  document.querySelector('#task-title').textContent = `${labels[mode].action} a file`;
  document.querySelector('#task-description').textContent = labels[mode].description;
  submitLabel.textContent = `${labels[mode].action} file`;
});

reveal.addEventListener('click', () => showPassphrase(passphrase.type === 'password'));
fileInput.addEventListener('change', () => selectFile(fileInput.files[0] ?? null));
passphrase.addEventListener('input', clearError);
confirmation.addEventListener('input', clearError);

dropzone.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (!submit.disabled) dropzone.classList.add('dragging');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  if (submit.disabled) return;
  const dropped = event.dataTransfer.files;
  if (dropped.length !== 1) {
    showError('Choose one file at a time.', fileInput);
    return;
  }
  fileInput.value = '';
  selectFile(dropped[0]);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  clearError();
  clearResult();
  if (!file) {
    showError('Choose an input file first.', fileInput);
    return;
  }
  if (mode === 'encrypt' && passphrase.value !== confirmation.value) {
    showError('The passphrases do not match.', confirmation);
    return;
  }

  const payload = new FormData();
  payload.append('passphrase', passphrase.value);
  payload.append('file', file, 'input');
  const name = suggestedName();
  const controller = new AbortController();
  operationController = controller;
  clearPassphrases();
  setBusy(true);
  clearActivity();
  activityStarted = performance.now();
  setActivity('Uploading');
  addActivity('Receiving file', `Sending ${fileSize(file.size)} to the local vault.`);
  announcement.textContent = `${labels[mode].busy} ${file.name}`;
  try {
    const response = await fetch(`/api/${mode}`, {
      method: 'POST',
      body: payload,
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { Accept: activityType },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    if (!response.ok) {
      const message = await response.text();
      if (!controller.signal.aborted) failActivity(message || 'Keyvault could not process the file.');
      return;
    }
    setActivity('Running');
    const outcome = await readActivity(response);
    if (controller.signal.aborted) return;
    if (outcome.error) {
      failActivity(outcome.error);
      return;
    }
    setActivity('Complete');
    addActivity('Ready to download', `${fileSize(outcome.blob.size)} received.`, 'final');
    objectUrl = URL.createObjectURL(outcome.blob);
    download.href = objectUrl;
    download.download = name;
    resultName.textContent = name;
    resultName.title = name;
    result.hidden = false;
    announcement.textContent = `${name} is ready to download.`;
    download.focus();
  } catch {
    if (!controller.signal.aborted) {
      failActivity('Could not complete the transfer. Check that keyvault is running and try again.');
    }
  } finally {
    payload.delete('passphrase');
    payload.delete('file');
    if (operationController === controller) {
      operationController = null;
      setBusy(false);
      if (result.hidden) {
        announcement.textContent = '';
        passphrase.focus();
      }
    }
  }
});

window.addEventListener('pagehide', () => {
  operationController?.abort();
  operationController = null;
  setBusy(false);
  clearPassphrases();
  clearResult();
  clearActivity();
});
