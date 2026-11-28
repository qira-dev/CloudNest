import { Router } from 'express';

/**
 * GET /api/health — non-sensitive liveness + SQLite readiness check.
 * No environment values, paths, or secrets are exposed.
 */
export function healthRouter(appVersion: string, checkDb?: () => boolean, instanceId?: string): Router {
  const router = Router();
  router.get('/api/health', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (instanceId) {
      res.set('X-CloudNest-Instance', instanceId);
    }
    if (checkDb) {
      try {
        if (!checkDb()) {
          res.status(503).json({ status: 'degraded', version: appVersion });
          return;
        }
      } catch {
        res.status(503).json({ status: 'degraded', version: appVersion });
        return;
      }
    }
    res.status(200).json({ status: 'ok', version: appVersion });
  });
  return router;
}
