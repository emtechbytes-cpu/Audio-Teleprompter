/** Log in to have the same scripts on every device, or see how that is going. */
import { useEffect, useState } from 'react';
import type { SyncStatus } from './scriptSync';
import Sheet from './Sheet';
import type { AccountActions, AccountState } from './useAccount';

export const SYNC_TEXT: Record<SyncStatus, string> = {
  syncing: 'Saving your scripts online…',
  saved: 'Your scripts are saved online.',
  offline: 'You are offline. Your scripts are saved here, and go online when you are back.',
  problem: 'Some scripts could not be saved online. They are safe on this device, and the app keeps trying.',
};

/** One line under the list of scripts: where else they can be found. */
export function AccountLine({ account, onOpen }: { account: AccountState; onOpen(): void }) {
  if (account.login === 'unknown') return null;
  if (account.login === 'in') return <p className="hint account-line">{SYNC_TEXT[account.sync]}</p>;
  return (
    <button type="button" className="link-btn account-line" onClick={onOpen}>
      Log in to have these on your other devices
    </button>
  );
}

export default function AccountSheet({
  account,
  actions,
  google,
  onClose,
}: {
  account: AccountState;
  actions: AccountActions;
  /** Whether the Google window can open here. */
  google: boolean;
  onClose(): void;
}) {
  useEffect(() => actions.prepare(), []); // once, when it opens
  return (
    <Sheet title={account.login === 'in' ? 'Your account' : 'Log in'} onClose={onClose}>
      <AccountBody account={account} actions={actions} google={google} />
    </Sheet>
  );
}

export function AccountBody({
  account,
  actions,
  google,
}: {
  account: AccountState;
  actions: AccountActions;
  google: boolean;
}) {
  const [isNew, setIsNew] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const messages = (
    <div role="status">
      {account.problem !== null && <p className="problem">{account.problem}</p>}
      {account.note !== null && <p>{account.note}</p>}
    </div>
  );

  if (account.login === 'unknown') return <p className="hint">One moment…</p>;
  if (account.login === 'in') {
    return (
      <div className="account">
        <p>
          Logged in as <strong>{account.email}</strong>
        </p>
        <p role="status">{SYNC_TEXT[account.sync]}</p>
        <p className="hint">
          Log in with the same account on another device to find your scripts there. Voice recordings stay on each
          device, so press Prepare voice once on each.
        </p>
        {!account.hasPassword && <SetPassword email={account.email} busy={account.busy} onSet={actions.addPassword} />}
        {messages}
        <button type="button" className="btn" disabled={account.busy} onClick={actions.logOut}>
          Log out
        </button>
        <p className="hint">Logging out takes your scripts off this device. They stay in your account.</p>
      </div>
    );
  }

  return (
    <form
      className="account"
      onSubmit={(event) => {
        event.preventDefault();
        if (isNew) actions.createAccount(email.trim(), password);
        else actions.logIn(email.trim(), password);
      }}
    >
      <p>Log in to have the same scripts on your phone, your computer and anywhere else. The app also works without.</p>
      {google && (
        <button type="button" className="btn" disabled={account.busy} onClick={actions.logInWithGoogle}>
          Continue with Google
        </button>
      )}
      {!google && (
        <p className="hint">
          Do you use Google on your computer? Log in there, open Account and set a password. Then use your Google
          email and that password here.
        </p>
      )}
      <div className="field">
        <label className="field-label" htmlFor="account-email">
          Email
        </label>
        <input
          id="account-email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="account-password">
          Password
        </label>
        <input
          id="account-password"
          type="password"
          autoComplete={isNew ? 'new-password' : 'current-password'}
          required
          minLength={isNew ? 6 : undefined}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      {messages}
      <button type="submit" className="btn btn-solid" disabled={account.busy}>
        {account.busy ? 'One moment' : isNew ? 'Create account' : 'Log in'}
      </button>
      <div className="account-links">
        <button type="button" className="link-btn" onClick={() => setIsNew(!isNew)}>
          {isNew ? 'I already have an account' : 'Create an account'}
        </button>
        {!isNew && (
          <button
            type="button"
            className="link-btn"
            disabled={account.busy || email.trim() === ''}
            onClick={() => actions.resetPassword(email.trim())}
          >
            Forgot password
          </button>
        )}
      </div>
      <p className="hint">Your scripts are then stored online, where only your account can open them.</p>
    </form>
  );
}

/** For a Google account: a way in on an iPhone's Home Screen, where Google's window cannot open. */
function SetPassword({ email, busy, onSet }: { email: string; busy: boolean; onSet(password: string): void }) {
  const [password, setPassword] = useState('');
  return (
    <form
      className="account"
      onSubmit={(event) => {
        event.preventDefault();
        onSet(password);
      }}
    >
      {/* So that a password manager saves the password with the right email. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <div className="field">
        <label className="field-label" htmlFor="new-password">
          Set a password for your phone
        </label>
        <input
          id="new-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={6}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <p className="hint">
          The app on an iPhone's Home Screen cannot log in with Google. There, use this email and password. Google
          keeps working here.
        </p>
      </div>
      <button type="submit" className="btn btn-solid" disabled={busy}>
        {busy ? 'One moment' : 'Set password'}
      </button>
    </form>
  );
}
