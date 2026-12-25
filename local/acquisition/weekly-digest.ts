import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataPath, validateDataRoot } from './paths.ts';

/**
 * Local Weekly Digest compiler & optional Resend dispatcher (runs on Workstation,
 * zero Cloudflare cron cost).
 *
 * Usage:
 *   node --experimental-strip-types local/acquisition/weekly-digest.ts          # compile draft only
 *   node --experimental-strip-types local/acquisition/weekly-digest.ts --send   # send via Resend API
 *
 * Env for --send (either Fasthosts/standard SMTP or Resend API):
 *   SMTP_HOST        e.g. smtp.livemail.co.uk (Fasthosts)
 *   SMTP_PORT        465 (SSL) or 587 (STARTTLS), default 465
 *   SMTP_USER        e.g. operator@example.com
 *   SMTP_PASS        mailbox password
 *   SMTP_FROM        default: "The Trace Manifest <operator@example.com>"
 *   -- or --
 *   RESEND_API_KEY   Resend API key (free tier: 3,000 emails/month)
 *   RESEND_FROM      Sender address (default: "The Trace Manifest <digest@thetracemanifest.com>")
 */

const REPO_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

interface PublishedStory {
  title: string;
  slug: string;
  summary: string | null;
  topic: string | null;
  published_at: string | null;
}

interface Subscriber {
  email: string;
  unsubscribe_token: string;
}

function queryProdD1<T>(sql: string): T[] {
  try {
    const out = execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', 'trace-manifest-db', '--remote', '--yes', '--json', '--command', sql],
      { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const parsed = JSON.parse(out);
    return Array.isArray(parsed?.[0]?.results) ? parsed[0].results : [];
  } catch {
    return [];
  }
}

function trimSentence(text: string, maxLen = 210): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-]+$/, '')}…`;
}

function escHtml(s: string): string {
  return String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function main() {
  const send = process.argv.includes('--send');
  const root = validateDataRoot(process.env.TRACE_LOCAL_DATA_ROOT ?? '/mnt/trace-data/local-acquisition');
  const today = new Date().toISOString().slice(0, 10);
  const outDir = dataPath(root, 'digests', today);
  mkdirSync(outDir, { recursive: true });

  const seed = JSON.parse(readFileSync(new URL('./engram-seed.json', import.meta.url), 'utf8'));
  const rel = JSON.parse(readFileSync(new URL('./engram-relations-seed.json', import.meta.url), 'utf8'));

  const stories = queryProdD1<PublishedStory>(
    `SELECT title, slug, summary, topic, published_at
       FROM story_clusters
      WHERE publication_status = 'published' AND slug IS NOT NULL
        AND datetime(COALESCE(published_at, created_at)) >= datetime('now', '-7 days')
      ORDER BY COALESCE(published_at, created_at) DESC
      LIMIT 12`,
  );

  const md = [
    `# The Trace Manifest — Weekly AI & Local-AI Digest (${today})`,
    '',
    ...(stories.length > 0
      ? [
          '## Top Published Stories This Week',
          ...stories.map((s) => `- **${s.title}** (${String(s.published_at ?? '').slice(0, 10)}) — ${String(s.summary ?? '').slice(0, 180)} [Read](https://thetracemanifest.com/stories/${s.slug})`),
          '',
        ]
      : []),
    '## Engram Matrix Snapshot',
    `- **Hardware profiles tracked:** ${seed.hardware_profiles.length}`,
    `- **Inference engines, routers & harnesses:** ${seed.inference_engines.length}`,
    `- **Models & quants:** ${seed.model_variants.length}`,
    `- **Verified compatibility & launch routes:** ${rel.engine_hardware_compatibility.length}`,
    '',
    '## Featured Local AI Models',
    ...seed.model_variants.slice(-8).map((m: any) => `- **${m.name}** (\`${m.quantization ?? m.quant_format}\`)`),
    '',
    '## Interactive Tools',
    '- **Will It Run? Rig Builder:** https://thetracemanifest.com/hardware',
    '- **Model & Harness Directory:** https://thetracemanifest.com/models',
    '- **What Changed (Download Pulse):** https://thetracemanifest.com/changelog',
    '- **Ask TRACE:** https://thetracemanifest.com/ask-trace',
    '',
  ].join('\n');

  const renderHtml = (unsubUrl: string) => `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#090d16;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#090d16;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="620" cellspacing="0" cellpadding="0" style="max-width:620px;width:100%;background:#111827;border:1px solid #1f2937;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px;border-top:4px solid #f59e0b;background:linear-gradient(135deg,#111827 0%,#0f172a 100%);">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#f59e0b;">The Trace Manifest &middot; Evidence Desk</div>
              <h1 style="margin:8px 0 6px;font-size:24px;line-height:1.25;color:#f8fafc;">Weekly AI &amp; Local-AI Briefing</h1>
              <div style="font-size:13px;color:#94a3b8;">Issue date: ${escHtml(today)} &middot; Curated, evidence-linked developments &amp; local hardware updates</div>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px 6px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="25%" style="padding:10px 8px;background:#1e293b;border-radius:8px;text-align:center;">
                    <div style="font-size:18px;font-weight:700;color:#2dd4bf;">${seed.hardware_profiles.length}</div>
                    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">GPUs &amp; Rigs</div>
                  </td>
                  <td width="8"></td>
                  <td width="25%" style="padding:10px 8px;background:#1e293b;border-radius:8px;text-align:center;">
                    <div style="font-size:18px;font-weight:700;color:#f59e0b;">${seed.inference_engines.length}</div>
                    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">Engines &amp; Tools</div>
                  </td>
                  <td width="8"></td>
                  <td width="25%" style="padding:10px 8px;background:#1e293b;border-radius:8px;text-align:center;">
                    <div style="font-size:18px;font-weight:700;color:#38bdf8;">${seed.model_variants.length}</div>
                    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">Models</div>
                  </td>
                  <td width="8"></td>
                  <td width="25%" style="padding:10px 8px;background:#1e293b;border-radius:8px;text-align:center;">
                    <div style="font-size:18px;font-weight:700;color:#c4b5fd;">${rel.engine_hardware_compatibility.length}</div>
                    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">Launch Routes</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          ${stories.length > 0 ? `
          <tr>
            <td style="padding:20px 28px 8px;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2dd4bf;margin-bottom:12px;">Top Stories This Week</div>
              ${stories.map((s) => `
                <div style="margin-bottom:12px;padding:14px 16px;background:#0f172a;border:1px solid #1e293b;border-left:3px solid #f59e0b;border-radius:8px;">
                  <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">
                    <span style="color:#2dd4bf;font-weight:600;">${escHtml((s.topic || 'ai').replace(/-/g, ' '))}</span> &middot; ${escHtml(String(s.published_at ?? '').slice(0, 10))}
                  </div>
                  <a href="https://thetracemanifest.com/stories/${encodeURIComponent(s.slug)}" style="font-size:15px;font-weight:700;color:#f8fafc;text-decoration:none;line-height:1.35;display:block;">${escHtml(s.title)}</a>
                  <p style="margin:6px 0 8px;font-size:13px;line-height:1.5;color:#cbd5e1;">${escHtml(trimSentence(String(s.summary ?? ''), 210))}</p>
                  <a href="https://thetracemanifest.com/stories/${encodeURIComponent(s.slug)}" style="font-size:12px;font-weight:600;color:#f59e0b;text-decoration:none;">Read evidence &rarr;</a>
                </div>
              `).join('')}
            </td>
          </tr>` : ''}
          <tr>
            <td style="padding:14px 28px 24px;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#2dd4bf;margin-bottom:10px;">Explore Live Tools</div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="padding:4px 4px 4px 0;"><a href="https://thetracemanifest.com/hardware" style="display:block;padding:10px 12px;background:#f59e0b;color:#0f172a;font-weight:700;font-size:13px;text-align:center;text-decoration:none;border-radius:6px;">Rig Builder</a></td>
                  <td style="padding:4px;"><a href="https://thetracemanifest.com/models" style="display:block;padding:10px 12px;background:#1e293b;color:#f8fafc;font-weight:600;font-size:13px;text-align:center;text-decoration:none;border-radius:6px;border:1px solid #334155;">Models &amp; Evals</a></td>
                  <td style="padding:4px;"><a href="https://thetracemanifest.com/changelog" style="display:block;padding:10px 12px;background:#1e293b;color:#f8fafc;font-weight:600;font-size:13px;text-align:center;text-decoration:none;border-radius:6px;border:1px solid #334155;">Download Pulse</a></td>
                  <td style="padding:4px 0 4px 4px;"><a href="https://thetracemanifest.com/ask-trace" style="display:block;padding:10px 12px;background:#1e293b;color:#2dd4bf;font-weight:600;font-size:13px;text-align:center;text-decoration:none;border-radius:6px;border:1px solid #334155;">Ask TRACE</a></td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background:#0b1120;border-top:1px solid #1e293b;font-size:12px;color:#64748b;line-height:1.5;">
              Spot a new local engine, quant, or correction? Reply to this email or write to <a href="mailto:tips@thetracemanifest.com" style="color:#94a3b8;">tips@thetracemanifest.com</a>.<br>
              You received this because you subscribed at <a href="https://thetracemanifest.com" style="color:#94a3b8;">thetracemanifest.com</a>. <a href="${escHtml(unsubUrl)}" style="color:#f59e0b;">Unsubscribe in 1 click</a>.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const mdPath = join(outDir, 'weekly-digest.md');
  const htmlPath = join(outDir, 'weekly-digest.html');
  writeFileSync(mdPath, md, 'utf8');
  writeFileSync(htmlPath, renderHtml('https://thetracemanifest.com/subscribe'), 'utf8');

  if (!send) {
    console.log(JSON.stringify({ ok: true, mode: 'draft', date: today, stories: stories.length, mdPath, htmlPath }));
    return;
  }

  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey && !(smtpHost && smtpUser && smtpPass)) {
    throw new Error('Configure either SMTP_HOST/SMTP_USER/SMTP_PASS (e.g. Fasthosts smtp.livemail.co.uk) or RESEND_API_KEY when running with --send');
  }

  const testTo = process.env.DIGEST_TEST_TO?.trim();
  const subscribers: Subscriber[] = testTo
    ? [{ email: testTo, unsubscribe_token: 'test-preview-token' }]
    : queryProdD1<Subscriber>(
        `SELECT email, unsubscribe_token FROM newsletter_subscribers WHERE status = 'active'`,
      );

  const subject = `The Trace Manifest — Weekly AI Digest (${today})`;
  let sent = 0;
  let failed = 0;

  if (smtpHost && smtpUser && smtpPass) {
    const smtpPort = Number(process.env.SMTP_PORT || 465);
    const fromAddr = process.env.SMTP_FROM?.trim() || `The Trace Manifest <${smtpUser}>`;
    const pyScript = `
import os, sys, json, smtplib, ssl
from email.message import EmailMessage
host = os.environ["SMTP_HOST"]
port = int(os.environ.get("SMTP_PORT", "465"))
user = os.environ["SMTP_USER"]
pw = os.environ["SMTP_PASS"]
from_addr = os.environ["DIGEST_FROM"]
payload = json.loads(sys.stdin.read())
ctx = ssl.create_default_context()
sent = 0
failed = 0
srv = smtplib.SMTP_SSL(host, port, context=ctx, timeout=20) if port == 465 else smtplib.SMTP(host, port, timeout=20)
with srv:
    if port != 465:
        srv.starttls(context=ctx)
    srv.login(user, pw)
    for item in payload:
        try:
            msg = EmailMessage()
            msg["Subject"] = item["subject"]
            msg["From"] = from_addr
            msg["Reply-To"] = os.environ.get("SMTP_REPLY_TO", "digest@thetracemanifest.com")
            msg["To"] = item["to"]
            msg.set_content(item["text"])
            msg.add_alternative(item["html"], subtype="html")
            srv.send_message(msg)
            sent += 1
        except Exception as e:
            failed += 1
print(json.dumps({"sent": sent, "failed": failed}))
`;
    const items = subscribers.map((sub) => {
      const unsubUrl = `https://thetracemanifest.com/api/unsubscribe?token=${encodeURIComponent(sub.unsubscribe_token)}`;
      return {
        to: sub.email,
        subject,
        html: renderHtml(unsubUrl),
        text: `${md}\nUnsubscribe: ${unsubUrl}\n`,
      };
    });
    const out = execFileSync('python3', ['-c', pyScript], {
      input: JSON.stringify(items),
      encoding: 'utf8',
      env: { ...process.env, SMTP_HOST: smtpHost, SMTP_PORT: String(smtpPort), SMTP_USER: smtpUser, SMTP_PASS: smtpPass, DIGEST_FROM: fromAddr },
    });
    const res = JSON.parse(out.trim());
    sent = Number(res.sent ?? 0);
    failed = Number(res.failed ?? 0);
  } else {
    const from = process.env.RESEND_FROM?.trim() || 'The Trace Manifest <digest@thetracemanifest.com>';
    for (const sub of subscribers) {
      const unsubUrl = `https://thetracemanifest.com/api/unsubscribe?token=${encodeURIComponent(sub.unsubscribe_token)}`;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [sub.email],
          subject,
          html: renderHtml(unsubUrl),
          text: `${md}\nUnsubscribe: ${unsubUrl}\n`,
        }),
      });
      if (res.ok) sent++; else failed++;
    }
  }
  console.log(JSON.stringify({ ok: failed === 0, mode: testTo ? 'test-send' : 'send', transport: smtpHost ? 'smtp' : 'resend', date: today, stories: stories.length, subscribers: subscribers.length, sent, failed }));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
