import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { UserProfile } from '../types/platform.ts';

const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Isolated secondary Firebase App strictly for Google Drive CDN authorization.
// Logging in / changing account / signing out here NEVER affects the primary Google SSO session.
const cdnApp =
  getApps().find((a) => a.name === 'lensastudio-cdn-auth') ||
  initializeApp(firebaseConfig, 'lensastudio-cdn-auth');
export const cdnAuth = getAuth(cdnApp);

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/forms.body.readonly',
  'https://www.googleapis.com/auth/chat.messages.create',
  'https://www.googleapis.com/auth/contacts.readonly',
];

const CDN_ONLY_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
];

const googleProvider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  googleProvider.addScope(scope);
}

// Strict in-memory token caches (never persisted to localStorage/sessionStorage)
let cachedWorkspaceAccessToken: string | null = null;
let cachedCdnAccessToken: string | null = null;
let cachedDemoSessionToken: string | null = null;
let cachedDemoProfile: UserProfile | null = null;
let isSigningIn = false;

export const initFirebaseAuth = (
  onUserChange: (user: User | null, workspaceToken: string | null) => void
) => {
  return onAuthStateChanged(auth, (user) => {
    if (!user && !isSigningIn) {
      cachedWorkspaceAccessToken = null;
    }
    onUserChange(user, cachedWorkspaceAccessToken);
  });
};

export const signInWithGoogleSSO = async (): Promise<{
  user: User;
  idToken: string;
  workspaceAccessToken: string | null;
}> => {
  try {
    isSigningIn = true;
    cachedDemoSessionToken = null;
    cachedDemoProfile = null;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedWorkspaceAccessToken = credential?.accessToken ?? null;
    const idToken = await result.user.getIdToken();
    return {
      user: result.user,
      idToken,
      workspaceAccessToken: cachedWorkspaceAccessToken,
    };
  } finally {
    isSigningIn = false;
  }
};

/**
 * Isolated secondary Google OAuth popup for Google Drive CDN account selection.
 * Uses `prompt: 'select_account'` on `cdnAuth` so choosing `cdnsaya@gmail.com`
 * never logs out or alters `akunsaya@gmail.com` on primary `auth`.
 */
export const signInWithGoogleForCdnOnly = async (): Promise<{
  email: string;
  accessToken: string;
}> => {
  const cdnProvider = new GoogleAuthProvider();
  for (const scope of CDN_ONLY_SCOPES) {
    cdnProvider.addScope(scope);
  }
  cdnProvider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(cdnAuth, cdnProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || '';
  if (!accessToken) {
    throw new Error('Google Drive CDN OAuth did not return a Drive access token.');
  }
  cachedCdnAccessToken = accessToken;
  const email = result.user.email || 'cdn-oauth@google.com';
  return { email, accessToken };
};

export const getWorkspaceAccessToken = (): string | null => {
  return cachedWorkspaceAccessToken;
};

export const getIsolatedCdnAccessToken = (): string | null => {
  return cachedCdnAccessToken;
};

export const setDemoSession = (token: string | null, profile: UserProfile | null) => {
  cachedDemoSessionToken = token;
  cachedDemoProfile = profile;
};

export const getDemoSessionToken = (): string | null => {
  return cachedDemoSessionToken;
};

export const getDemoProfile = (): UserProfile | null => {
  return cachedDemoProfile;
};

export const getFirebaseIdToken = async (): Promise<string | null> => {
  const user = auth.currentUser;
  if (user) {
    return user.getIdToken();
  }
  if (cachedDemoSessionToken) {
    return cachedDemoSessionToken;
  }
  return null;
};

export const signOutGoogle = async (): Promise<void> => {
  cachedWorkspaceAccessToken = null;
  cachedDemoSessionToken = null;
  cachedDemoProfile = null;
  await auth.signOut();
};

export const clearIsolatedCdnSession = async (): Promise<void> => {
  cachedCdnAccessToken = null;
  await cdnAuth.signOut().catch(() => {});
};
