import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import {
  doc,
  type Firestore,
  getDoc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { UserProfile } from '../types/platform.ts';

const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);
export const auth = getAuth(app);

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    { experimentalForceLongPolling: true },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      return;
    } catch (error) {
      const isOffline =
        error instanceof Error && error.message.includes('the client is offline');
      if (!isOffline) {
        // Permission denied or document missing confirms live backend connectivity
        return;
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}
if (typeof window !== 'undefined') {
  void testConnection();
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

/**
 * Synchronizes the authenticated user's split profile (users/{uid}/public/profile
 * and users/{uid}/private/info) atomically to Firestore, adhering strictly to
 * firebase-blueprint.json maxLength/pattern constraints and firestore.rules invariants.
 */
export async function syncAuthenticatedUserToFirestore(user: User): Promise<void> {
  if (!user.uid || !user.emailVerified || !VALID_ID_REGEX.test(user.uid) || user.uid.length > 128) {
    return;
  }
  const publicPath = `users/${user.uid}/public/profile`;
  const privatePath = `users/${user.uid}/private/info`;

  let existsPublic = false;
  try {
    const snap = await getDoc(doc(db, publicPath));
    existsPublic = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, publicPath);
  }

  const cleanDisplayName = (user.displayName || user.email?.split('@')[0] || 'Studio Member')
    .trim()
    .slice(0, 120) || 'Studio Member';
  const cleanAvatarUrl = (user.photoURL || '').trim().slice(0, 500);
  const cleanEmail = (user.email || '').trim().slice(0, 254);

  if (!existsPublic && cleanEmail.length >= 3) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, publicPath), {
        uid: user.uid,
        displayName: cleanDisplayName,
        avatarUrl: cleanAvatarUrl,
        role: 'customer',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, privatePath), {
        uid: user.uid,
        email: cleanEmail,
        preferredLang: 'id',
        preferredCurrency: 'IDR',
        kycStatus: 'unverified',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, privatePath);
    }
  }
}

// Isolated secondary Firebase App strictly for Google Drive CDN authorization.
// Logging in / changing account / signing out here NEVER affects the primary Google SSO session.
const cdnApp =
  getApps().find((a) => a.name === 'lensastudio-cdn-auth') ||
  initializeApp(firebaseConfig, 'lensastudio-cdn-auth');
export const cdnAuth = getAuth(cdnApp);

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
];

export const DRIVE_BACKUP_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.appdata',
];

export const WORKSPACE_SCOPES = [
  ...CALENDAR_SCOPES,
  ...DRIVE_BACKUP_SCOPES,
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/tasks',
];

const CDN_ONLY_SCOPES = [...DRIVE_BACKUP_SCOPES];

// Primary Google SSO requests basic profile + email identity only, preventing
// upfront auth/user-cancelled ("IdP denied access") errors from restricted Workspace scopes.
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Strict in-memory token caches (never persisted to localStorage/sessionStorage)
let cachedWorkspaceAccessToken: string | null = null;
let cachedCdnAccessToken: string | null = null;
let cachedDemoSessionToken: string | null = null;
let cachedDemoProfile: UserProfile | null = null;
let isSigningIn = false;

export const isFirebaseAuthCancellation = (err: unknown): boolean => {
  const code = String((err as any)?.code || '');
  const msg = String((err as any)?.message || '');
  return (
    code === 'auth/user-cancelled' ||
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    msg.includes('auth/user-cancelled') ||
    msg.includes('IdP denied access')
  );
};

export const getFriendlyAuthErrorMessage = (
  err: unknown,
  language: 'id' | 'en' = 'id'
): string => {
  const code = String((err as any)?.code || '');
  if (isFirebaseAuthCancellation(err)) {
    return language === 'id'
      ? 'Login Google dibatalkan atau izin belum disetujui. Silakan coba lagi atau gunakan Akun Demo.'
      : 'Google Sign-In was cancelled or permission was declined. You can retry anytime or use a Demo account.';
  }
  if (code === 'auth/popup-blocked') {
    return language === 'id'
      ? 'Popup login diblokir oleh browser. Izinkan pop-up untuk melanjutkan masuk dengan Google.'
      : 'Sign-in popup was blocked by your browser. Please allow pop-ups and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return language === 'id'
      ? 'Domain aplikasi ini belum diizinkan pada Firebase Auth Authorized Domains.'
      : 'This domain is not listed in Firebase Auth Authorized Domains.';
  }
  return (err as any)?.message || (language === 'id' ? 'Gagal masuk dengan Google.' : 'Google Sign-In failed.');
};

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
    if (credential?.accessToken) {
      cachedWorkspaceAccessToken = credential.accessToken;
    }
    const idToken = await result.user.getIdToken();
    await syncAuthenticatedUserToFirestore(result.user).catch(() => {});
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
 * Incremental Google Workspace scope authorization (e.g. Calendar or Drive Backup).
 * Preserves existing signed-in SSO session if denied, and falls back to basic SSO
 * if the user was not signed in yet and declined sensitive Workspace scopes.
 */
export const authorizeWorkspaceScopes = async (
  scopes: string[] = CALENDAR_SCOPES
): Promise<{
  user: User;
  idToken: string;
  workspaceAccessToken: string | null;
  fallbackBasicOnly: boolean;
}> => {
  const wasSignedIn = Boolean(auth.currentUser);
  const wsProvider = new GoogleAuthProvider();
  for (const scope of scopes) {
    wsProvider.addScope(scope);
  }
  wsProvider.setCustomParameters({
    include_granted_scopes: 'true',
    ...(auth.currentUser?.email ? { login_hint: auth.currentUser.email } : { prompt: 'select_account' }),
  });

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, wsProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedWorkspaceAccessToken = credential?.accessToken ?? cachedWorkspaceAccessToken;
    const idToken = await result.user.getIdToken();
    return {
      user: result.user,
      idToken,
      workspaceAccessToken: cachedWorkspaceAccessToken,
      fallbackBasicOnly: false,
    };
  } catch (err) {
    if (!wasSignedIn && isFirebaseAuthCancellation(err)) {
      const basic = await signInWithGoogleSSO();
      return { ...basic, fallbackBasicOnly: true };
    }
    throw err;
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
