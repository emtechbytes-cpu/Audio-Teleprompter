/** "Send to phone" on the computer: sends at once, then shows how it went. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { qrCode } from './qr';
import type { LinkInfo } from './sendToPhone';
import { readLink } from './sendToPhone';
import Sheet from './Sheet';

export interface PhoneSheetProps {
  scriptId: string;
  scriptName: string;
  /** Sends the script; gives the time it was sent. */
  send(): Promise<number>;
  onClose(): void;
}

const ASK_EVERY_MS = 2500;

export default function PhoneSheet(props: PhoneSheetProps) {
  const [link, setLink] = useState<LinkInfo | null | 'asking'>('asking');
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const { scriptId } = props;
  const sendRef = useRef(props.send);
  sendRef.current = props.send;

  useEffect(() => {
    let gone = false;
    let timer = 0;
    const ask = async (): Promise<void> => {
      const answer = await readLink();
      if (gone) return;
      setLink(answer);
      timer = window.setTimeout(() => void ask(), ASK_EVERY_MS);
    };
    void ask();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let gone = false;
    setProblem(null);
    setSentAt(null);
    // A moment later, so that a panel opened and closed at once sends nothing
    // (development mode does exactly that, and would send everything twice).
    const timer = window.setTimeout(() => {
      sendRef.current().then(
        (at) => {
          if (!gone) setSentAt(at);
        },
        (error: unknown) => {
          if (!gone) setProblem(error instanceof Error ? error.message : 'The script could not be sent.');
        },
      );
    }, 0);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [scriptId, tries]);

  return (
    <Sheet title="Send to phone" onClose={props.onClose}>
      <PhoneSheetBody
        scriptName={props.scriptName}
        link={link}
        sentAt={sentAt}
        received={
          sentAt !== null &&
          link !== null &&
          link !== 'asking' &&
          (link.sent[scriptId]?.receivedAt ?? 0) >= sentAt
        }
        problem={problem}
        onSendAgain={() => setTries((n) => n + 1)}
      />
    </Sheet>
  );
}

export interface PhoneSheetBodyProps {
  scriptName: string;
  link: LinkInfo | null | 'asking';
  sentAt: number | null;
  received: boolean;
  problem: string | null;
  onSendAgain(): void;
}

export function PhoneSheetBody({ link, sentAt, received, problem, ...props }: PhoneSheetBodyProps) {
  const blocked = link !== 'asking' && (link === null || link.url === null);
  return (
    <div className="phone-sheet">
      {blocked ? (
        <LinkProblem link={link} />
      ) : problem !== null ? (
        <div className="problem" role="alert">
          <p>{problem}</p>
        </div>
      ) : (
        <p className="phone-status" role="status">
          {received ? (
            <>
              <strong>“{props.scriptName}” is on your phone.</strong> It plays there without this
              computer. Open it and choose Pocket mode.
            </>
          ) : sentAt === null ? (
            <strong>Sending “{props.scriptName}”…</strong>
          ) : (
            <>
              <strong>“{props.scriptName}” is ready for your phone.</strong> Open Teleprompter on the
              phone. The script appears there by itself.
            </>
          )}
        </p>
      )}
      {problem !== null && (
        <button type="button" className="btn" onClick={props.onSendAgain}>
          Try again
        </button>
      )}
      {link !== 'asking' && link !== null && link.url !== null && <FirstTime url={link.url} />}
    </div>
  );
}

function LinkProblem({ link }: { link: LinkInfo | null }) {
  return (
    <div className="problem" role="alert">
      {link === null && <p>The app cannot reach its own phone link. Reload this page, then try again.</p>}
      {link?.problem === 'port' && (
        <p>Another copy of this app already uses the phone link. Close that copy, then restart this one.</p>
      )}
      {link?.problem === 'not-built' && (
        <p>
          The phone’s copy of the app has not been made yet. In the project folder, run{' '}
          <code>npm run build</code>.
        </p>
      )}
      {link?.problem === 'no-tailscale' && (
        <p>Tailscale is not running on this computer. Open it and sign in.</p>
      )}
      {link?.problem === 'not-shared' && (
        <>
          <p>This app is not shared with your phone yet. Run this once in a terminal:</p>
          <p>
            <code>tailscale serve --bg --https=10443 http://127.0.0.1:{link.port}</code>
          </p>
          <p>Only devices signed in to your own Tailscale can open it.</p>
        </>
      )}
    </div>
  );
}

function FirstTime({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="phone-first">
      <h3>First time on this phone</h3>
      <div className="phone-first-row">
        <QrPicture text={url} />
        <ol>
          <li>Open the Tailscale app on the phone and switch it on.</li>
          <li>Point the camera at this code and open the link in Safari.</li>
          <li>Tap Share, then “Add to Home Screen”.</li>
          <li>
            Open Teleprompter from the Home Screen while Tailscale is still on. Wait until the script
            appears.
          </li>
        </ol>
      </div>
      <p className="phone-link-row">
        <code>{url}</code>
        <button
          type="button"
          className="btn btn-small"
          onClick={() =>
            void navigator.clipboard.writeText(url).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </p>
    </section>
  );
}

/** Dark on white whatever the theme: that is what cameras read best. */
function QrPicture({ text }: { text: string }) {
  const grid = useMemo(() => qrCode(text), [text]);
  if (grid === null) return null;
  const size = grid.length + 8;
  const path = grid
    .flatMap((row, r) => row.map((dark, c) => (dark ? `M${c + 4} ${r + 4}h1v1h-1z` : '')))
    .join('');
  return (
    <svg
      className="phone-qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Code that opens the app on your phone"
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
