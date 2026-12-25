import {DatabaseSync} from 'node:sqlite';
import {canonical,sha256} from '../core.ts';

// Never use Store here: its constructor configures WAL/settings. Investigation
// needs a genuinely read-only handle to the existing operational evidence.
export function readProtectedPilotState(path:string):Record<string,any> {
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  const pilot='trace-deepseek-quality-usd005-001',old='trace-history-pilot-001';
  const components:Record<string,unknown>={
   campaigns:db.prepare('SELECT * FROM p1_campaigns WHERE campaign_id IN (?,?) ORDER BY campaign_id').all(pilot,old),
   requests:db.prepare('SELECT * FROM p1_campaign_requests WHERE campaign_id=? ORDER BY request_id').all(pilot),
   queue:db.prepare('SELECT * FROM p1_queue WHERE campaign_id IN (?,?) ORDER BY job_id').all(pilot,old),
   amendments:db.prepare('SELECT * FROM p1_campaign_window_amendments WHERE campaign_id=? ORDER BY amendment_id').all(pilot),
   request_windows:db.prepare('SELECT w.* FROM p1_campaign_request_windows w JOIN p1_campaign_requests r USING(request_id) WHERE r.campaign_id=? ORDER BY w.request_id').all(pilot),
   request_times:db.prepare('SELECT t.* FROM p1_campaign_attempt_times t JOIN p1_campaign_requests r USING(request_id) WHERE r.campaign_id=? ORDER BY t.request_id').all(pilot),
   metrics:db.prepare('SELECT m.* FROM p1_campaign_metrics m JOIN p1_campaign_requests r USING(request_id) WHERE r.campaign_id=? ORDER BY m.request_id').all(pilot),
   manifest:db.prepare('SELECT value FROM settings WHERE key=?').get(`quality-pilot:${pilot}:manifest`),
   source:db.prepare("SELECT document_json FROM documents WHERE document_json LIKE '%release/127680127%' ORDER BY document_id").all(),
  };
  const campaign=(components.campaigns as any[]).find(c=>c.campaign_id===pilot),request=(components.requests as any[])[0];
  if(!campaign||campaign.state!=='paused'||!request||request.attempt_count!==1||request.charged_microusd!==141||
    sha256(campaign.approval_json)!=='64b01efa9f44a5b1b0d29a5818f5a9e25641fde666caa23444ff087761d29177'||
    sha256(campaign.config_json)!=='284b40b4cb8e19c8c758624b45149bf69d8d5005d21b8a435d0f23d504e717c7'||
    sha256(request.response_json)!=='ce73e80cdc8ab31a8c282b8eb320ba61b4dd30d606c03531a412317f17db3cc7'||
    sha256((components.manifest as any).value)!=='dbc6d8c2f1c0c74adcfef8e1ae03117472666b4acf08800e33f5d1eb39a2c1c1')throw new Error('Starting protected pilot identities/state differ from the preserved failure');
  const hashes=Object.fromEntries(Object.entries(components).map(([name,value])=>[name,sha256(canonical(value))]));
  return {schema:'trace-entity-r1-protected-state-v1',hashes,state_sha256:sha256(canonical(hashes)),paid_attempts:(components.requests as any[]).length,
   pending_pilot_jobs:(components.queue as any[]).filter(q=>q.campaign_id===pilot&&q.state==='pending').length,ledger_microusd:141,campaign_state:'paused'};
 }finally{db.close();}
}
