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

const labels = {
  encrypt: { action: 'Encrypt', busy: 'Encrypting', description: 'Create a passphrase-protected .enc copy.' },
  decrypt: { action: 'Decrypt', busy: 'Decrypting', description: 'Recover the contents of a keyvault file.' },
};

let mode = 'encrypt';
let file = null;
let objectUrl = null;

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
  clearPassphrases();
  setBusy(true);
  announcement.textContent = `${labels[mode].busy} ${file.name}`;
  try {
    const response = await fetch(`/api/${mode}`, {
      method: 'POST',
      body: payload,
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) {
      const message = await response.text();
      showError(message || 'Keyvault could not process the file.');
      return;
    }
    objectUrl = URL.createObjectURL(await response.blob());
    download.href = objectUrl;
    download.download = name;
    resultName.textContent = name;
    resultName.title = name;
    result.hidden = false;
    announcement.textContent = `${name} is ready to download.`;
    download.focus();
  } catch {
    showError('Could not complete the transfer. Check that keyvault is running and try again.');
  } finally {
    payload.delete('passphrase');
    payload.delete('file');
    setBusy(false);
    if (result.hidden) {
      announcement.textContent = '';
      passphrase.focus();
    }
  }
});

window.addEventListener('pagehide', () => {
  clearPassphrases();
  clearResult();
});
