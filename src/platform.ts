// Cross-origin HTTP that works inside instagram.com despite its CSP.
// Userscript: GM.xmlHttpRequest. Extension: message to the background worker. Elsewhere (tests, dev page): fetch.

export interface XResponse {
  status: number;
  text: string;
  json<T = unknown>(): T;
}

export interface XRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string | FormData | Blob;
}

declare const GM: { xmlHttpRequest?: (d: any) => void } | undefined;
declare const GM_xmlhttpRequest: ((d: any) => void) | undefined;
declare const chrome: any;

const wrap = (status: number, text: string): XResponse => ({
  status,
  text,
  json: <T,>() => JSON.parse(text) as T,
});

const gmRequest = (): ((d: any) => void) | undefined => {
  try {
    if (typeof GM !== 'undefined' && GM?.xmlHttpRequest) return GM.xmlHttpRequest.bind(GM);
  } catch {}
  try {
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
  } catch {}
  return undefined;
};

const inExtension = (): boolean => {
  try {
    return typeof chrome !== 'undefined' && !!chrome?.runtime?.id;
  } catch {
    return false;
  }
};

async function viaExtension(url: string, req: XRequest): Promise<XResponse> {
  // FormData/Blob can't cross the message channel: serialise to a list of parts.
  let body: unknown = req.body;
  if (req.body instanceof FormData) {
    const parts: { name: string; value: string; filename?: string; type?: string; b64?: boolean }[] = [];
    for (const [name, v] of req.body.entries()) {
      if (typeof v === 'string') parts.push({ name, value: v });
      else {
        const buf = new Uint8Array(await v.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
        parts.push({ name, value: btoa(bin), filename: (v as File).name || 'file', type: v.type, b64: true });
      }
    }
    body = { formData: parts };
  }
  const res = await chrome.runtime.sendMessage({ kind: 'icn:xfetch', url, method: req.method ?? 'GET', headers: req.headers, body });
  if (!res || res.error) throw new Error(res?.error ?? 'extension request failed');
  return wrap(res.status, res.text);
}

export async function xfetch(url: string, req: XRequest = {}): Promise<XResponse> {
  const gm = gmRequest();
  if (gm) {
    return new Promise((resolve, reject) => {
      gm({
        url,
        method: req.method ?? 'GET',
        headers: req.headers,
        data: req.body,
        onload: (r: any) => resolve(wrap(r.status, r.responseText ?? '')),
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
        timeout: 30000,
      });
    });
  }
  if (inExtension()) return viaExtension(url, req);
  const r = await fetch(url, { method: req.method ?? 'GET', headers: req.headers, body: req.body as BodyInit | undefined });
  return wrap(r.status, await r.text());
}
