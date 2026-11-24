import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { verifyDemoSessionToken } from '../lib/demo-session.ts';
import { getActiveEnvironmentPolicy } from '../db/repository.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  isDemoSession?: boolean;
}

async function resolveDemoTokenIfAllowed(token: string): Promise<DecodedIdToken | null> {
  if (!token.startsWith('demo_v1.')) return null;
  const policy = await getActiveEnvironmentPolicy();
  if (policy.mode !== 'demo' && policy.mode !== 'development') {
    const err: any = new Error(
      `Demo simulator tokens are strictly disabled in ${policy.mode} mode.`
    );
    err.status = 403;
    throw err;
  }
  const verified = await verifyDemoSessionToken(token);
  if (!verified) return null;
  return {
    uid: verified.uid,
    email: verified.email,
    name: verified.name,
    aud: 'lensastudio-demo',
    auth_time: Math.floor(Date.now() / 1000),
    exp: Math.floor(verified.exp / 1000),
    firebase: { identities: {}, sign_in_provider: 'demo_simulator' },
    iat: Math.floor(Date.now() / 1000),
    iss: 'lensastudio-demo-simulator',
    sub: verified.uid,
  } as DecodedIdToken;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    if (token.startsWith('demo_v1.')) {
      const demoUser = await resolveDemoTokenIfAllowed(token);
      if (!demoUser) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired demo token' });
      }
      req.user = demoUser;
      req.isDemoSession = true;
      return next();
    }
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    next();
  } catch (error: any) {
    if (error?.status === 403) {
      return res.status(403).json({ error: error.message });
    }
    console.error('Error verifying Firebase ID token:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    try {
      if (token.startsWith('demo_v1.')) {
        const demoUser = await resolveDemoTokenIfAllowed(token);
        if (demoUser) {
          req.user = demoUser;
          req.isDemoSession = true;
        }
      } else {
        req.user = await adminAuth.verifyIdToken(token);
      }
    } catch {
      // Ignore invalid optional token for public endpoints
    }
  }
  next();
};
