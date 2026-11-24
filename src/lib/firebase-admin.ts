import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const projectId =
  process.env.FIREBASE_PROJECT_ID ||
  firebaseConfig.projectId ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  undefined;

const app = getApps().length
  ? getApp()
  : initializeApp(projectId && projectId !== 'remixed-project-id' ? { projectId } : undefined);

export const adminAuth = getAuth(app);
