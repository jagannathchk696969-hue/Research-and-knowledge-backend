import { getSupabaseAdmin } from '../config/supabase.js';
import { AppError } from '../utils/errors.js';

export async function getDashboardStats(req, res, next) {
  try {
    const supabase = getSupabaseAdmin();
    const userId = req.user.id;

    const [sessionsRes, reportsRes, docsRes] = await Promise.all([
      supabase
        .from('research_sessions')
        .select('id, status, research_depth, created_at')
        .eq('user_id', userId),
      supabase
        .from('research_reports')
        .select('id, is_saved, created_at')
        .eq('user_id', userId),
      supabase
        .from('uploaded_documents')
        .select('id, processing_status, created_at')
        .eq('user_id', userId),
    ]);

    if (sessionsRes.error || reportsRes.error || docsRes.error) {
      throw new AppError('Failed to retrieve dashboard statistics.', 500, 'DB_ERROR');
    }

    const sessions = sessionsRes.data || [];
    const reports = reportsRes.data || [];
    const docs = docsRes.data || [];

    const sessionIds = sessions.map((s) => s.id);
    let claimsStats = { Supported: 0, 'Partially Supported': 0, 'Conflicting Evidence': 0, Unverified: 0 };
    if (sessionIds.length > 0) {
      const { data: claims } = await supabase
        .from('research_claims')
        .select('verification_status')
        .in('session_id', sessionIds);
      for (const c of claims || []) {
        if (claimsStats[c.verification_status] !== undefined) {
          claimsStats[c.verification_status] += 1;
        }
      }
    }

    // Build 7-day activity series for Recharts analytics
    const dailyMap = new Map();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, {
        date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        sessions: 0,
        reports: 0,
      });
    }
    for (const s of sessions) {
      const key = String(s.created_at).slice(0, 10);
      if (dailyMap.has(key)) dailyMap.get(key).sessions += 1;
    }
    for (const r of reports) {
      const key = String(r.created_at).slice(0, 10);
      if (dailyMap.has(key)) dailyMap.get(key).reports += 1;
    }

    res.status(200).json({
      success: true,
      data: {
        totalSessions: sessions.length,
        completedReports: reports.length,
        savedReports: reports.filter((r) => r.is_saved).length,
        uploadedDocuments: docs.length,
        activeSessions: sessions.filter((s) =>
          ['queued', 'planning', 'researching', 'verifying', 'generating_report'].includes(s.status)
        ).length,
        verificationBreakdown: Object.entries(claimsStats).map(([name, value]) => ({ name, value })),
        activityTimeline: [...dailyMap.values()],
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getDashboardRecent(req, res, next) {
  try {
    const supabase = getSupabaseAdmin();
    const userId = req.user.id;

    const [sessionsRes, reportsRes] = await Promise.all([
      supabase
        .from('research_sessions')
        .select('id, session_code, title, original_question, status, research_depth, source_mode, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(6),
      supabase
        .from('research_reports')
        .select('id, session_id, title, is_saved, created_at, updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(5),
    ]);

    res.status(200).json({
      success: true,
      data: {
        recentSessions: sessionsRes.data || [],
        recentReports: reportsRes.data || [],
      },
    });
  } catch (err) {
    next(err);
  }
}

