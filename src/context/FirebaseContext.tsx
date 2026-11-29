import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  signInWithFirebaseGoogle,
  signOutFirebaseUser,
  type GoogleSignInOptions,
} from '../firebase';
import {
  getWorkspaceAccessToken,
  setWorkspaceAccessToken,
  subscribeWorkspaceToken,
} from '../services/workspaceAuth';
import {
  clearRememberedGoogleAccount,
  loadRememberedGoogleAccount,
  saveRememberedGoogleAccount,
  type RememberedGoogleAccount,
} from '../utils/authSession';

interface FirebaseContextValue {
  firebaseUser: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  workspaceAccessToken: string | null;
  hasWorkspaceToken: boolean;
  rememberedAccount: RememberedGoogleAccount | null;
  signInWithGoogle: (opts?: GoogleSignInOptions) => Promise<{ user: User; accessToken: string | null } | null>;
  signOut: () => Promise<void>;
  forgetRememberedAccount: () => void;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  firebaseUser: null,
  authReady: false,
  isSigningIn: false,
  authError: null,
  workspaceAccessToken: null,
  hasWorkspaceToken: false,
  rememberedAccount: null,
  signInWithGoogle: async () => null,
  signOut: async () => {},
  forgetRememberedAccount: () => {},
});

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [workspaceAccessToken, setTokenState] = useState<string | null>(() =>
    getWorkspaceAccessToken()
  );
  const [rememberedAccount, setRememberedAccount] = useState<RememberedGoogleAccount | null>(() =>
    loadRememberedGoogleAccount()
  );

  useEffect(() => {
    const unsubToken = subscribeWorkspaceToken((tok) => {
      setTokenState(tok);
    });
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      if (user) {
        const saved = saveRememberedGoogleAccount({
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL,
        });
        if (saved) setRememberedAccount(saved);
      } else {
        setWorkspaceAccessToken(null);
      }
      setAuthReady(true);
    });
    return () => {
      unsubToken();
      unsubAuth();
    };
  }, []);

  const signInWithGoogle = useCallback(
    async (opts?: GoogleSignInOptions): Promise<{ user: User; accessToken: string | null } | null> => {
      setIsSigningIn(true);
      setAuthError(null);
      try {
        const { user, accessToken } = await signInWithFirebaseGoogle(opts);
        setFirebaseUser(user);
        setWorkspaceAccessToken(accessToken);
        const saved = saveRememberedGoogleAccount({
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL,
        });
        if (saved) setRememberedAccount(saved);
        return { user, accessToken };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Google Sign-in failed.';
        setAuthError(msg);
        throw err;
      } finally {
        setIsSigningIn(false);
      }
    },
    []
  );

  const signOut = useCallback(async () => {
    setAuthError(null);
    setWorkspaceAccessToken(null);
    await signOutFirebaseUser();
    setFirebaseUser(null);
  }, []);

  const forgetRememberedAccount = useCallback(() => {
    clearRememberedGoogleAccount();
    setRememberedAccount(null);
  }, []);

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        authReady,
        isSigningIn,
        authError,
        workspaceAccessToken,
        hasWorkspaceToken: Boolean(workspaceAccessToken),
        rememberedAccount,
        signInWithGoogle,
        signOut,
        forgetRememberedAccount,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
};

export function useFirebase(): FirebaseContextValue {
  return useContext(FirebaseContext);
}
