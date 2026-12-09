import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The backend runs on Deno and cannot be executed here, so this guards the rules that are easy to break by editing:
// every change is written to the audit trail, and the unauthenticated nightly call checks its secret.
const read = (f: string) => readFileSync(`supabase/functions/aging-invoices/${f}`, 'utf8');
const all = ['index.ts', 'risk.ts', 'sync.ts', 'refresh.ts', 'schedule.ts'].map(read).join('\n');

describe('audit coverage', () => {
  it.each([
    'category_created', 'category_renamed', 'category_removed', 'invoice_categories_changed', 'ai_summary_generated',
    'broker_status_changed', 'risk_scores_recalculated', 'aging_sync_manual', 'aging_sync_automated', 'broker_refresh_manual', 'broker_refresh_failed',
  ])('records %s', (action) => {
    expect(all).toContain(action);
  });
  it('records scoring settings changes (save and reset)', () => {
    expect(all).toContain("'risk_config_reset'");
    expect(all).toContain("'risk_config_save'");
  });
});

describe('access rules', () => {
  const index = read('index.ts');
  it('rejects a cron call without the shared secret', () => {
    expect(index).toContain('body.secret !== cfg.cron_secret');
  });
  it('limits the audit log and scoring/status changes to owners and platform admins', () => {
    expect(index).toMatch(/audit_list[\s\S]{0,120}if \(!canManage\)/);
    expect(read('risk.ts')).toContain('canManage');
  });
  it('strips the Bearer prefix correctly', () => {
    expect(index).toContain('/^Bearer' + String.fromCharCode(92) + 's+/i');
  });
  it('never sends the portal password or secrets to the browser', () => {
    expect(index).not.toMatch(/json\([^)]*password/i);
  });
});
