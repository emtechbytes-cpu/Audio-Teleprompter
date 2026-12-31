/**
 * Firebase: who is logged in, and the online copy of their scripts. Only
 * loaded once someone opens the account panel or is already logged in.
 */
import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getFirestore,
  onSnapshot,
  runTransaction,
} from 'firebase/firestore';
import type { OnlineScript, OnlineScripts, WriteResult } from './scriptSync';
import { OfflineError } from './scriptSync';

// These name the project; they are not secrets. What protects the scripts is
// firestore.rules, which lets each person reach only their own.
const app = initializeApp({
  apiKey: 'AIzaSyCRyxb38obbLTlqi1Ylez07wgY3mPrX3P4',
  authDomain: 'audio-teleprompter-c994.firebaseapp.com',
  projectId: 'audio-teleprompter-c994',
  appId: '1:371312752909:web:3e1d891b281b94ab531844',
});
const auth = getAuth(app);
const database = getFirestore(app);

/** `VITE_FIREBASE_EMULATOR=1`: a practice server on this computer. */
if (import.meta.env.VITE_FIREBASE_EMULATOR) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(database, '127.0.0.1', 8085);
}

export interface Person {
  uid: string;
  email: string;
  /** False for someone who has only ever used Google. */
  hasPassword: boolean;
}

export const watchPerson = (onPerson: (person: Person | null) => void): (() => void) =>
  onAuthStateChanged(auth, (user) => onPerson(
      user && {
        uid: user.uid,
        email: user.email ?? '',
        hasPassword: user.providerData.some((way) => way.providerId === EmailAuthProvider.PROVIDER_ID),
      },
    ),
  );

const MESSAGES: Record<string, string> = {
  'auth/invalid-credential': 'That email and password do not match. Check them, or reset the password.',
  'auth/invalid-email': 'That does not look like an email address.',
  'auth/email-already-in-use': 'There is already an account with this email. Log in instead.',
  'auth/weak-password': 'Use a password of at least 6 characters.',
  'auth/too-many-requests': 'Too many tries. Wait a few minutes, then try again.',
  'auth/network-request-failed': 'There is no connection. Check the internet, then try again.',
  'auth/popup-blocked': 'The browser blocked the Google window. Allow pop-ups for this site, or use an email and password.',
  'auth/unauthorized-domain': 'Google login is not set up for this address yet. Use an email and password.',
};

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? '');

/** What to tell the user, or null when they closed the window themselves. */
export function loginProblem(error: unknown): string | null {
  const code = codeOf(error);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return null;
  return MESSAGES[code] ?? 'That did not work. Try again in a moment.';
}

export const logIn = async (email: string, password: string): Promise<void> => {
  await signInWithEmailAndPassword(auth, email, password);
};
export const createAccount = async (email: string, password: string): Promise<void> => {
  await createUserWithEmailAndPassword(auth, email, password);
};
export const logInWithGoogle = async (): Promise<void> => {
  await signInWithPopup(auth, new GoogleAuthProvider());
};
/** Give a Google account a password too: the same account, a second way in. */
export async function addPassword(password: string): Promise<void> {
  const user = auth.currentUser;
  if (user === null) throw new Error('Nobody is logged in.');
  try {
    await updatePassword(user, password);
  } catch (error) {
    if (codeOf(error) !== 'auth/requires-recent-login') throw error;
    // Logged in a while ago: Google asks once more who this is.
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
    await updatePassword(user, password);
  }
}
export const resetPassword = (email: string): Promise<void> => sendPasswordResetEmail(auth, email);
export const logOut = (): Promise<void> => signOut(auth);

export function onlineScripts(uid: string): OnlineScripts {
  const scripts = collection(database, 'users', uid, 'scripts');
  return {
    watch: (onScripts, onError) =>
      onSnapshot(
        scripts,
        { includeMetadataChanges: true },
        (snapshot) => {
          // Not from the server: only what this visit happens to remember.
          if (snapshot.metadata.fromCache) {
            if (!navigator.onLine) onError(new OfflineError());
            return;
          }
          onScripts(new Map(snapshot.docs.map((d) => [d.id, d.data() as OnlineScript])));
        },
        onError,
      ),
    write: async (id, script) => {
      if (!navigator.onLine) throw new OfflineError();
      try {
        return await runTransaction(database, async (transaction): Promise<WriteResult> => {
          const ref = doc(scripts, id);
          const found = await transaction.get(ref);
          const current = found.exists() ? (found.data() as OnlineScript) : null;
          if ((current?.version ?? 0) + 1 !== script.version) return { ok: false, current };
          transaction.set(ref, script);
          return { ok: true };
        });
      } catch (error) {
        if (['unavailable', 'deadline-exceeded'].includes(codeOf(error))) throw new OfflineError();
        throw error;
      }
    },
  };
}
