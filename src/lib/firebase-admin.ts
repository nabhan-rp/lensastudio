import fs from 'fs';
import path from 'path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function resolveConfigProjectId(): string | undefined {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId?: string };
      if (parsed?.projectId) return parsed.projectId;
    }
  } catch {
    // fallback to env vars / ADC
  }
  return undefined;
}

const projectId =
  process.env.FIREBASE_PROJECT_ID ||
  resolveConfigProjectId() ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  undefined;

const app = getApps().length
  ? getApp()
  : initializeApp(projectId && projectId !== 'remixed-project-id' ? { projectId } : undefined);

export const adminAuth = getAuth(app);
