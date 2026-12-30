const projectUrl = (import.meta.env.VITE_SUPABASE_URL || 'https://lqzryvjwxgtfadhapzjy.supabase.co').replace(/\/$/, '');
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_mzMpJo0EClHZG5f2Qsz0WQ_bE-1M0aF';

export const isSupabaseConfigured = Boolean(projectUrl && anonKey && !projectUrl.includes('your-project'));
const SESSION_KEY = 'ravpekeach:supabase-session:v1';

function readSession(): Session | null {
  try { const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); return value?.access_token && value?.refresh_token ? value : null; } catch { return null; }
}
function saveSession(value: Session) {
  value.expires_at = Math.floor(Date.now() / 1000) + (value.expires_in || 3600);
  localStorage.setItem(SESSION_KEY, JSON.stringify(value));
}
async function authRequest(path: string, body: unknown) {
  const response = await fetch(projectUrl + '/auth/v1/' + path, { method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.msg || data.message || 'Authentication unavailable');
  return data as Session;
}
async function getSession(): Promise<Session> {
  let current = readSession();
  if (current && (current.expires_at || 0) > Math.floor(Date.now() / 1000) + 60) return current;
  if (current) {
    try { current = await authRequest('token?grant_type=refresh_token', { refresh_token: current.refresh_token }); saveSession(current); return current; }
    catch { localStorage.removeItem(SESSION_KEY); }
  }
  current = await authRequest('signup', { data: {} });
  if (!current.access_token || !current.refresh_token) throw new Error('Anonymous sign-in is not enabled for this project');
  saveSession(current);
  return current;
}
async function call<T>(action: string, values: Record<string, unknown> = {}): Promise<T> {
  if (!isSupabaseConfigured) throw new Error('החיבור לשירות הדיווחים עדיין לא הוגדר.');
  const session = await getSession();
  const response = await fetch(projectUrl + '/functions/v1/reports', { method: 'POST', headers: { apikey: anonKey, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...values }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'לא ניתן להשלים את הפעולה.');
  return data as T;
}
export const reportApi = {
  list: () => call<{ reports: ApiReport[]; userStatus: { warnings: number; blocked: boolean; last_notice: string | null } }>('list'),
  create: (values: { line: string; direction: string; location: string; latitude: number; longitude: number }) => call<{ ok: true }>('create', values),
  confirm: (id: string) => call<{ ok: boolean }>('confirm', { id }),
  flag: (id: string) => call<{ message: string; removed: boolean }>('falseFlag', { id }),
  acknowledgeNotice: () => call<{ ok: true }>('ackNotice'),
};
