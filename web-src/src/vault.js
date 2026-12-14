// Talks to the local keyvault Axum server.
// POST /api/encrypt|decrypt  (multipart: passphrase, file)
// Response streams a custom activity log, then the finished file.

const ACTIVITY_TYPE = 'application/vnd.keyvault.activity';

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length);
  return `${(bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit - 1]}`;
}

const STAGES = {
  'header-validated': ['Header parsed', 'Format and Argon2id parameters accepted.'],
  'parameters-generated': ['Salt and nonces generated', 'Fresh salt plus separate wrapping and stream nonces.'],
  'deriving-kek': ['Deriving the KEK', 'Argon2id derives the key-encryption key from your passphrase.'],
  'kek-derived': ['KEK derived', 'The key-encryption key is ready.'],
  'dek-generated': ['DEK generated', 'A fresh random 256-bit data key for this file.'],
  'dek-wrapped': ['DEK wrapped', 'AES-256-GCM protects the data key with the KEK.'],
  'dek-unwrapped': ['DEK unwrapped', 'AES-256-GCM verified the wrap and recovered the data key.'],
  'stream-started': ['Stream started', 'AES-256-GCM now processes 64 KiB records.'],
};

function count(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid activity count');
  return Number(value);
}

function readDownload(reader, first, expected) {
  let received = first.length;
  if (received > expected) throw new Error('Unexpected download data');
  const stream = new ReadableStream({
    start(controller) { if (first.length) controller.enqueue(first); },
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

// Parses the newline-delimited activity stream, calling onEvent for each entry.
async function readActivity(response, mode, onEvent) {
  if (response.headers.get('content-type') !== ACTIVITY_TYPE || !response.body) throw new Error('Missing activity stream');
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
          onEvent({ kind: 'ready' });
          return { blob: await readDownload(reader, value.subarray(offset), expected) };
        }
        emitProgress(event, fields, mode, onEvent);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function emitProgress(event, fields, mode, onEvent) {
  if (fields.length === 0 && Object.hasOwn(STAGES, event)) {
    const [title, detail] = STAGES[event];
    onEvent({ kind: 'stage', title, detail });
    return;
  }
  if (fields.length !== 3 || (event !== 'record' && event !== 'final-record')) throw new Error('Invalid activity event');
  const [number, size, total] = fields.map(count);
  if (event === 'final-record') {
    const action = mode === 'encrypt' ? 'Authentication tag written' : 'Authentication tag verified';
    onEvent({ kind: 'final', title: 'Final chunk', detail: `${action} · ${fileSize(size)} of data`, chunks: number, bytes: total });
  } else {
    const action = mode === 'encrypt' ? 'encrypted' : 'authenticated';
    onEvent({ kind: 'chunk', title: `Chunk ${number.toLocaleString()} ${action}`, detail: `${fileSize(size)} · ${fileSize(total)} total`, chunks: number, bytes: total });
  }
}

// Runs one encrypt/decrypt operation. onEvent streams activity; returns a Blob.
export async function runOperation({ mode, file, passphrase, onEvent, signal }) {
  const payload = new FormData();
  payload.append('passphrase', passphrase);
  payload.append('file', file, 'input');
  try {
    const response = await fetch(`/api/${mode}`, {
      method: 'POST',
      body: payload,
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { Accept: ACTIVITY_TYPE },
      signal,
    });
    if (!response.ok) {
      const message = await response.text();
      throw new Error(message || 'Keyvault could not process the file.');
    }
    const outcome = await readActivity(response, mode, onEvent);
    if (outcome.error) throw new Error(outcome.error);
    return outcome.blob;
  } finally {
    payload.delete('passphrase');
    payload.delete('file');
  }
}

export function suggestedName(mode, name) {
  if (mode === 'encrypt') return `${name}.enc`;
  if (/^.+\.enc$/i.test(name)) return name.slice(0, -4);
  return `${name}.decrypted`;
}
