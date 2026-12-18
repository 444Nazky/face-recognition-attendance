import db from '../db.js';

export function logAudit({ actorType = 'admin', actorId = '', action, targetType = '', targetId = '', details = {}, req = null }) {
  try {
    db.prepare(
      `INSERT INTO audit_logs (actor_type, actor_id, action, target_type, target_id, details_json, ip, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      String(actorType),
      String(actorId ?? ''),
      String(action),
      String(targetType ?? ''),
      String(targetId ?? ''),
      JSON.stringify(details || {}),
      String(req?.ip || ''),
      String(req?.headers?.['user-agent'] || ''),
      new Date().toISOString()
    );
  } catch (err) {
    console.error('audit log failed:', err.message);
  }
}
