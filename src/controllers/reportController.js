import { getSupabaseAdmin } from '../config/supabase.js';
import { buildReportPdfBuffer } from '../services/pdfExportService.js';
import { AppError } from '../utils/errors.js';

async function findOwnedReport(idOrSessionId, userId) {
  const supabase = getSupabaseAdmin();

  const { data: report, error } = await supabase
    .from('research_reports')
    .select('*')
    .or(`id.eq.${idOrSessionId},session_id.eq.${idOrSessionId}`)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw new AppError(`Failed to query report: ${error.message}`, 500, 'DB_ERROR');
  if (!report) throw new AppError('Research report not found.', 404, 'REPORT_NOT_FOUND');
  return report;
}

export async function listReports(req, res, next) {
  try {
    const supabase = getSupabaseAdmin();
    const savedOnly = req.query.saved === 'true';

    let query = supabase
      .from('research_reports')
      .select('id, session_id, title, is_saved, created_at, updated_at')
      .eq('user_id', req.user.id)
      .order('updated_at', { ascending: false });

    if (savedOnly) {
      query = query.eq('is_saved', true);
    }

    const { data: reports, error } = await query;
    if (error) throw new AppError(`Failed to list reports: ${error.message}`, 500, 'DB_ERROR');

    const sessionIds = (reports || []).map((r) => r.session_id);
    let sessionMap = new Map();
    if (sessionIds.length > 0) {
      const { data: sessions } = await supabase
        .from('research_sessions')
        .select('id, session_code, original_question, research_depth, source_mode, status')
        .in('id', sessionIds)
        .eq('user_id', req.user.id);
      sessionMap = new Map((sessions || []).map((s) => [s.id, s]));
    }

    const enriched = (reports || []).map((r) => ({
      ...r,
      session: sessionMap.get(r.session_id) || null,
    }));

    res.status(200).json({ success: true, data: { reports: enriched } });
  } catch (err) {
    next(err);
  }
}

export async function getReport(req, res, next) {
  try {
    const report = await findOwnedReport(req.params.id, req.user.id);
    const supabase = getSupabaseAdmin();

    const [sessionRes, questionsRes, sourcesRes, claimsRes, convRes] = await Promise.all([
      supabase.from('research_sessions').select('*').eq('id', report.session_id).eq('user_id', req.user.id).single(),
      supabase
        .from('research_questions')
        .select('*')
        .eq('session_id', report.session_id)
        .order('execution_order', { ascending: true }),
      supabase
        .from('research_sources')
        .select('*')
        .eq('session_id', report.session_id)
        .order('retrieved_at', { ascending: true }),
      supabase
        .from('research_claims')
        .select('*')
        .eq('session_id', report.session_id)
        .order('created_at', { ascending: true }),
      supabase
        .from('conversations')
        .select('*')
        .eq('session_id', report.session_id)
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: true }),
    ]);

    const claims = claimsRes.data || [];
    let evidence = [];
    if (claims.length > 0) {
      const { data: ev } = await supabase
        .from('claim_evidence')
        .select('*')
        .in(
          'claim_id',
          claims.map((c) => c.id)
        );
      evidence = ev || [];
    }

    const sourcesById = new Map((sourcesRes.data || []).map((s) => [s.id, s]));
    const claimsEnriched = claims.map((c) => {
      const ev = evidence.filter((e) => e.claim_id === c.id);
      return {
        ...c,
        supportingCitations: ev
          .filter((e) => e.evidence_type === 'supporting')
          .map((e) => sourcesById.get(e.source_id)?.citation_key)
          .filter(Boolean),
        contradictingCitations: ev
          .filter((e) => e.evidence_type === 'contradicting')
          .map((e) => sourcesById.get(e.source_id)?.citation_key)
          .filter(Boolean),
      };
    });

    res.status(200).json({
      success: true,
      data: {
        report,
        session: sessionRes.data || null,
        questions: questionsRes.data || [],
        sources: sourcesRes.data || [],
        claims: claimsEnriched,
        conversations: convRes.data || [],
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function toggleSaveReport(req, res, next) {
  try {
    const report = await findOwnedReport(req.params.id, req.user.id);
    const supabase = getSupabaseAdmin();

    const nextSaved = typeof req.body?.saved === 'boolean' ? req.body.saved : !report.is_saved;

    const { data: updated, error } = await supabase
      .from('research_reports')
      .update({ is_saved: nextSaved })
      .eq('id', report.id)
      .eq('user_id', req.user.id)
      .select('*')
      .single();

    if (error) throw new AppError(`Failed to update saved state: ${error.message}`, 500, 'DB_ERROR');

    res.status(200).json({
      success: true,
      data: { report: updated },
    });
  } catch (err) {
    next(err);
  }
}

export async function exportReportPdf(req, res, next) {
  try {
    const report = await findOwnedReport(req.params.id, req.user.id);
    const supabase = getSupabaseAdmin();

    const [sessionRes, claimsRes, sourcesRes] = await Promise.all([
      supabase.from('research_sessions').select('*').eq('id', report.session_id).eq('user_id', req.user.id).single(),
      supabase.from('research_claims').select('*').eq('session_id', report.session_id),
      supabase
        .from('research_sources')
        .select('*')
        .eq('session_id', report.session_id)
        .order('retrieved_at', { ascending: true }),
    ]);

    const pdfBuffer = await buildReportPdfBuffer({
      report,
      session: sessionRes.data,
      claims: claimsRes.data || [],
      sources: sourcesRes.data || [],
    });

    const safeFileName = (report.title || 'researchx-report')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName || 'researchx-report'}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
}

