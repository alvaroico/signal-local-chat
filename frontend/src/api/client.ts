const API_BASE = '';

export function getSessionToken(): string | null {
  return localStorage.getItem('sessionToken');
}

export function setSessionToken(token: string): void {
  localStorage.setItem('sessionToken', token);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSessionToken();
  const headers = new Headers(init?.headers ?? {});
  headers.set('content-type', 'application/json');
  if (token) {
    headers.set('x-session-token', token);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'request_failed' }));
    throw new Error(data.error ?? 'request_failed');
  }

  return res.json() as Promise<T>;
}

export const api = {
  initProfile: (nickname: string, deviceLabel = 'browser') =>
    request<{ sessionToken: string; user: { id: string; nickname: string; userCode: string }; device: { id: string } }>(
      '/api/profile/init',
      {
        method: 'POST',
        body: JSON.stringify({ nickname, deviceLabel })
      }
    ),
  me: () => request<{ id: string; nickname: string; userCode: string; deviceId: string; deviceLabel: string }>('/api/profile/me'),
  contacts: () => request<{ contacts: Array<{ id: string; nickname: string; userCode: string }> }>('/api/contacts'),
  addContact: (userCode: string) =>
    request<{ contact: { id: string; nickname: string; userCode: string } }>('/api/contacts/add-by-code', {
      method: 'POST',
      body: JSON.stringify({ userCode })
    }),
  messages: (contactId: string) => request<{ messages: Array<any> }>(`/api/conversations/${contactId}/messages`),
  resetSignalState: () => request<{ ok: boolean }>('/api/signal/reset-state', { method: 'POST', body: JSON.stringify({}) }),
  backupKeys: (payload: { encryptedBlob: string; kdf: { salt: string; iv: string; iterations: number; digest: string }; recoveryCodeHash: string }) =>
    request<{ ok: boolean }>('/api/keys/backup', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  restoreKeys: (recoveryCode: string) =>
    request<{ encryptedBlob: string; kdf: { salt: string; iv: string; iterations: number; digest: string }; updatedAt: string }>(
      '/api/keys/restore',
      {
        method: 'POST',
        body: JSON.stringify({ recoveryCode })
      }
    )
};
