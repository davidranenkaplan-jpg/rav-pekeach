import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Sign in required' }, 401);
    const auth = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: authError } = await auth.auth.getUser(token);
    if (authError || !user) return json({ error: 'Invalid session' }, 401);
    const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const body = req.method === 'GET' ? { action: 'list' } : await req.json();

    if (body.action === 'list') {
      await db.from('community_reports').delete().lte('expires_at', new Date().toISOString());
      const [{ data: rows, error }, { data: profile }] = await Promise.all([
        db.from('community_reports').select('*').gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(500),
        db.from('app_user_status').select('warnings,blocked,last_notice').eq('user_id', user.id).maybeSingle(),
      ]);
      if (error) throw error;
      const reports = (rows || []).map((r: any) => ({ id: r.id, authorId: r.author_id, falseFlaggedBy: [], line: r.line, direction: r.direction, location: r.location, time: new Date(r.created_at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }), confirmations: r.confirmations, expiresAt: new Date(r.expires_at).getTime(), position: [r.latitude, r.longitude] }));
      return json({ reports, userStatus: profile || { warnings: 0, blocked: false, last_notice: null } });
    }

    if (body.action === 'create') {
      const line = String(body.line || '').trim().slice(0, 40);
      const direction = String(body.direction || '').trim().slice(0, 100);
      const location = String(body.location || '').trim().slice(0, 160);
      const latitude = Number(body.latitude), longitude = Number(body.longitude);
      if (!line || !direction || !location || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return json({ error: 'Invalid report' }, 400);
      const { data: profile } = await db.from('app_user_status').select('blocked').eq('user_id', user.id).maybeSingle();
      if (profile?.blocked) return json({ error: 'הפרסום שלך חסום אחרי אזהרות קודמות.' }, 403);
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { count } = await db.from('community_reports').select('id', { count: 'exact', head: true }).eq('author_id', user.id).gt('created_at', since);
      if ((count || 0) >= 5) return json({ error: 'אפשר לפרסם עד חמישה דיווחים בעשר דקות.' }, 429);
      const { data, error } = await db.from('community_reports').insert({ author_id: user.id, line, direction, location, latitude, longitude }).select('*').single();
      if (error) throw error;
      return json({ report: data });
    }

    if (body.action === 'confirm') {
      const { data, error } = await db.rpc('confirm_community_report', { p_report_id: body.id });
      if (error) throw error;
      return json({ ok: !!data });
    }

    if (body.action === 'falseFlag') {
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { count: recentFlags } = await db.from('community_report_false_flags').select('report_id', { count: 'exact', head: true }).eq('flagger_id', user.id).gt('created_at', since);
      if ((recentFlags || 0) >= 20) return json({ error: 'יותר מדי סימונים בפרק זמן קצר. נסו שוב מאוחר יותר.' }, 429);
      const { data, error } = await db.rpc('flag_community_report_false', { p_report_id: body.id, p_flagger_id: user.id });
      if (error) throw error;
      const result = data as { removed?: boolean; flag_count?: number; author_id?: string; warnings?: number; blocked?: boolean };
      if (result.removed && result.author_id) {
        const message = result.blocked ? 'הדיווח שלך הוסר לאחר שני סימונים. בעקבות אזהרה קודמת, הפרסום שלך נחסם.' : 'הדיווח שלך הוסר לאחר שני סימונים. זו אזהרה לפני חסימת פרסום אם יוסר דיווח נוסף.';
        await db.from('app_user_status').update({ last_notice: message }).eq('user_id', result.author_id);
      }
      return json({ ...result, message: result.removed ? (result.blocked ? 'הדיווח הוסר והמשתמש נחסם לאחר אזהרה קודמת.' : 'הדיווח הוסר; אזהרה נשלחה ליוצר הדיווח.') : 'הדיווח סומן לבדיקה: ' + (result.flag_count || 0) + ' מתוך 2 סימונים.' });
    }

    if (body.action === 'ackNotice') {
      await db.from('app_user_status').update({ last_notice: null }).eq('user_id', user.id);
      return json({ ok: true });
    }
    return json({ error: 'Unknown action' }, 400);
  } catch (error) {
    console.error('reports function error', error);
    return json({ error: 'הבקשה לא הושלמה. נסו שוב בעוד רגע.' }, 500);
  }
});
