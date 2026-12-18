// Performs fetches the content script cannot make itself (Telegram Bot API only).
const ALLOWED_ORIGIN = 'https://api.telegram.org';

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildBody(body) {
  if (body == null || typeof body === 'string') return body ?? undefined;
  if (Array.isArray(body.formData)) {
    const fd = new FormData();
    for (const part of body.formData) {
      if (part.b64) {
        // b64 === true: `value` holds the base64 payload. A string b64 is accepted too.
        const data = typeof part.b64 === 'string' ? part.b64 : part.value;
        const blob = new Blob([b64ToBytes(data)], { type: part.type || 'application/octet-stream' });
        fd.append(part.name, blob, part.filename || 'file');
      } else {
        fd.append(part.name, part.value ?? '');
      }
    }
    return fd;
  }
  return undefined;
}

async function xfetch(msg) {
  let url;
  try {
    url = new URL(msg.url);
  } catch {
    return { error: 'invalid url' };
  }
  if (url.origin !== ALLOWED_ORIGIN) return { error: 'url not allowed' };
  try {
    const method = (msg.method || 'GET').toUpperCase();
    const headers = { ...(msg.headers || {}) };
    const body = method === 'GET' || method === 'HEAD' ? undefined : buildBody(msg.body);
    // Let the browser set the multipart boundary itself.
    if (body instanceof FormData) for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-type') delete headers[k];
    const res = await fetch(url.href, { method, headers, body });
    return { status: res.status, text: await res.text() };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.kind !== 'icn:xfetch') return false;
  if (sender.id !== chrome.runtime.id) return false;
  xfetch(msg).then(sendResponse);
  return true;
});
