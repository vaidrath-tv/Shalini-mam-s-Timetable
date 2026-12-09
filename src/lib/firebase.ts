import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const isGoogleAuthConfigured = Boolean(
  firebaseConfig &&
    typeof firebaseConfig.apiKey === 'string' &&
    firebaseConfig.apiKey.trim().length > 0 &&
    typeof firebaseConfig.authDomain === 'string' &&
    firebaseConfig.authDomain.trim().length > 0
);

const app = isGoogleAuthConfigured
  ? getApps().length
    ? getApps()[0]
    : initializeApp(firebaseConfig)
  : null;
export const auth = app ? getAuth(app) : null;

// Standard institutional Google Sign-In provider (basic identity scopes only)
export const googleSignInProvider = new GoogleAuthProvider();
googleSignInProvider.addScope('openid');
googleSignInProvider.addScope('email');
googleSignInProvider.addScope('profile');
googleSignInProvider.setCustomParameters({ prompt: 'select_account' });

export const SCOPES = ['openid', 'email', 'profile'];

export async function signInWithGoogleIdentity(): Promise<{
  user: User;
  idToken: string;
}> {
  if (!isGoogleAuthConfigured || !auth) {
    throw new Error('Google Sign-In is currently unavailable. Please sign in with your PRN or institutional email.');
  }
  const result = await signInWithPopup(auth, googleSignInProvider);
  const idToken = await result.user.getIdToken();
  return { user: result.user, idToken };
}

export async function signOutGoogle(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export function subscribeFirebaseAuth(cb: (user: User | null) => void) {
  if (!auth) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(auth, (user) => {
    cb(user);
  });
}
