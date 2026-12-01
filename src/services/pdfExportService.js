import PDFDocument from 'pdfkit';

/**
 * Generates a formatted PDF buffer from a ResearchX AI report and its metadata.
 */
export function buildReportPdfBuffer({ report, session, claims = [], sources = [] }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 56, left: 54, right: 54 },
      info: {
        Title: report.title || session?.title || 'ResearchX AI Report',
        Author: 'ResearchX AI Multi-Agent Platform',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header brand banner
    doc.fillColor('#2563eb').fontSize(10).font('Helvetica-Bold').text('RESEARCHX AI  •  AUTONOMOUS RESEARCH REPORT');
    doc.moveDown(0.4);
    doc.fillColor('#0f172a').fontSize(20).font('Helvetica-Bold').text(report.title || 'Research Report');
    doc.moveDown(0.3);
    doc
      .fillColor('#475569')
      .fontSize(9.5)
      .font('Helvetica')
      .text(
        `Session: ${session?.session_code || session?.id || 'N/A'}  |  Depth: ${
          (session?.research_depth || 'standard').toUpperCase()
        }  |  Generated: ${new Date(report.updated_at || report.created_at || Date.now()).toUTCString()}`
      );
    doc.moveDown(0.8);
    doc.moveTo(54, doc.y).lineTo(541, doc.y).strokeColor('#cbd5e1').lineWidth(1).stroke();
    doc.moveDown(1);

    // Render Markdown sections cleanly
    const lines = String(report.report_content || '').split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        doc.moveDown(0.4);
        continue;
      }

      if (line.startsWith('# ')) {
        doc.moveDown(0.6);
        doc.fillColor('#0f172a').fontSize(16).font('Helvetica-Bold').text(line.slice(2).trim());
        doc.moveDown(0.3);
      } else if (line.startsWith('## ')) {
        doc.moveDown(0.6);
        doc.fillColor('#1e3a8a').fontSize(13).font('Helvetica-Bold').text(line.slice(3).trim());
        doc.moveDown(0.25);
      } else if (line.startsWith('### ')) {
        doc.moveDown(0.4);
        doc.fillColor('#334155').fontSize(11).font('Helvetica-Bold').text(line.slice(4).trim());
        doc.moveDown(0.15);
      } else if (/^[-*]\s+/.test(line)) {
        const clean = line.replace(/^[-*]\s+/, '').replace(/\*\*(.*?)\*\*/g, '$1');
        doc.fillColor('#1e293b').fontSize(10).font('Helvetica').text(`•  ${clean}`, {
          indent: 12,
          lineGap: 3,
        });
      } else if (/^\d+\.\s+/.test(line)) {
        const clean = line.replace(/\*\*(.*?)\*\*/g, '$1');
        doc.fillColor('#1e293b').fontSize(10).font('Helvetica').text(clean, {
          indent: 8,
          lineGap: 3,
        });
      } else {
        const clean = line.replace(/\*\*(.*?)\*\*/g, '$1').replace(/`(.*?)`/g, '$1');
        doc.fillColor('#1e293b').fontSize(10).font('Helvetica').text(clean, {
          lineGap: 3.5,
          align: 'left',
        });
      }
    }

    if (claims.length > 0) {
      doc.addPage();
      doc.fillColor('#1e3a8a').fontSize(14).font('Helvetica-Bold').text('Claim Verification Appendix');
      doc.moveDown(0.5);
      for (const claim of claims) {
        doc.fillColor('#0f172a').fontSize(10).font('Helvetica-Bold').text(`[${claim.verification_status}] ${claim.claim_text}`);
        doc
          .fillColor('#475569')
          .fontSize(9)
          .font('Helvetica')
          .text(`Assessment: ${claim.confidence_assessment} — ${claim.explanation}`, { lineGap: 2 });
        doc.moveDown(0.5);
      }
    }

    if (sources.length > 0) {
      doc.moveDown(0.8);
      doc.fillColor('#1e3a8a').fontSize(13).font('Helvetica-Bold').text('Verified Source Index');
      doc.moveDown(0.4);
      for (const src of sources) {
        const loc = src.source_type === 'pdf' ? `Uploaded PDF (p. ${src.page_number || 1})` : src.source_url;
        doc.fillColor('#0f172a').fontSize(9.5).font('Helvetica-Bold').text(`[${src.citation_key}] ${src.title}`);
        doc.fillColor('#2563eb').fontSize(8.5).font('Helvetica').text(loc || '');
        doc.moveDown(0.35);
      }
    }

    doc.end();
  });
}

