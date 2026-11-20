import { getWorkspaceAccessToken } from './firebase.ts';

function requireToken(): string {
  const token = getWorkspaceAccessToken();
  if (!token) {
    throw new Error('Google Workspace access token unavailable. Please sign in with Google first.');
  }
  return token;
}

export async function checkCalendarFreeBusy(dateStr: string): Promise<Array<{ start: string; end: string }>> {
  const token = requireToken();
  const timeMin = `${dateStr}T00:00:00Z`;
  const timeMax = `${dateStr}T23:59:59Z`;

  const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      timeMin,
      timeMax,
      items: [{ id: 'primary' }],
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Calendar freeBusy request failed');
  }
  const data = await res.json();
  return data?.calendars?.primary?.busy ?? [];
}

export async function createShootCalendarEvent(params: {
  summary: string;
  location: string;
  description: string;
  sessionDate: string;
  startTime: string;
  endTime: string;
  attendeeEmail: string;
}): Promise<{ id: string; htmlLink: string }> {
  const token = requireToken();
  const startIso = `${params.sessionDate}T${params.startTime}:00+07:00`;
  const endIso = `${params.sessionDate}T${params.endTime}:00+07:00`;

  const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: params.summary,
      location: params.location,
      description: params.description,
      start: { dateTime: startIso, timeZone: 'Asia/Jakarta' },
      end: { dateTime: endIso, timeZone: 'Asia/Jakarta' },
      attendees: params.attendeeEmail ? [{ email: params.attendeeEmail }] : [],
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Google Calendar event creation failed');
  }
  const data = await res.json();
  return { id: data.id, htmlLink: data.htmlLink };
}

export async function createClientGalleryFolder(folderName: string): Promise<{
  id: string;
  webViewLink: string;
}> {
  const token = requireToken();
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,webViewLink', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Google Drive folder creation failed');
  }
  return res.json();
}

export async function sendBookingGmailReceipt(params: {
  to: string;
  subject: string;
  bodyText: string;
}): Promise<{ id: string }> {
  const token = requireToken();
  const rawEmail = [
    `To: ${params.to}`,
    `Subject: ${params.subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    params.bodyText,
  ].join('\r\n');

  const encoded = btoa(unescape(encodeURIComponent(rawEmail)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: encoded }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Gmail send failed');
  }
  return res.json();
}

export async function createPhotographerTaskChecklist(params: {
  title: string;
  notes: string;
  dueDate: string;
}): Promise<{ id: string; title: string }> {
  const token = requireToken();
  const res = await fetch('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: params.title,
      notes: params.notes,
      due: `${params.dueDate}T09:00:00Z`,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Google Tasks creation failed');
  }
  return res.json();
}

export async function searchStudioContacts(query: string): Promise<Array<{ name: string; email: string }>> {
  const token = requireToken();
  const res = await fetch(
    `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(query)}&readMask=names,emailAddresses`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || 'Google Contacts search failed');
  }
  const data = await res.json();
  return (data?.results ?? []).map((r: any) => ({
    name: r?.person?.names?.[0]?.displayName || 'Contact',
    email: r?.person?.emailAddresses?.[0]?.value || '',
  }));
}
