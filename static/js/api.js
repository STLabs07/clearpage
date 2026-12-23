// Clearpage API client

async function handleJson(res) {
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  async health() {
    return handleJson(await fetch('/api/health'));
  },

  async recents() {
    return handleJson(await fetch('/api/recents'));
  },

  async openFile(file) {
    const fd = new FormData();
    fd.append('file', file);
    return handleJson(await fetch('/api/docs/open', { method: 'POST', body: fd }));
  },

  async openPath(path) {
    return handleJson(await fetch('/api/docs/open-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    }));
  },

  async createBlank(opts = {}) {
    return handleJson(await fetch('/api/docs/blank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    }));
  },

  async mergeFiles(files, filename = 'Merged.pdf') {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    fd.append('filename', filename);
    return handleJson(await fetch('/api/docs/merge', { method: 'POST', body: fd }));
  },

  async appendFile(docId, file) {
    const fd = new FormData();
    fd.append('file', file);
    return handleJson(await fetch(`/api/docs/${docId}/append`, { method: 'POST', body: fd }));
  },

  pageRenderUrl(docId, sourceIndex, zoom = 1.5, rot = 0) {
    const z = Math.max(0.15, Math.min(4.0, Number(zoom.toFixed(2))));
    return `/api/docs/${docId}/page/${sourceIndex}/render?zoom=${z}&rot=${rot % 360}`;
  },

  async pageContent(docId, sourceIndex) {
    return handleJson(await fetch(`/api/docs/${docId}/page/${sourceIndex}/content`));
  },

  async search(docId, query, caseSensitive = false) {
    return handleJson(await fetch(`/api/docs/${docId}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, caseSensitive }),
    }));
  },

  async exportPdf(docId, payload) {
    const res = await fetch(`/api/docs/${docId}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let msg = `Export failed (${res.status})`;
      try {
        const d = await res.json();
        if (d.error) msg = d.error;
      } catch (_) {}
      throw new Error(msg);
    }
    return res.blob();
  },

  async extractPages(docId, pages, filename) {
    const res = await fetch(`/api/docs/${docId}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages, filename }),
    });
    if (!res.ok) throw new Error('Extract failed');
    return res.blob();
  },

  async listSignatures() {
    return handleJson(await fetch('/api/signatures'));
  },

  async saveSignature(payload) {
    return handleJson(await fetch('/api/signatures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));
  },

  async deleteSignature(sigId) {
    return handleJson(await fetch(`/api/signatures/${sigId}`, { method: 'DELETE' }));
  },

  async cleanSignature(payload) {
    return handleJson(await fetch('/api/signatures/clean', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));
  },
};
