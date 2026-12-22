/**
 * The in-app help page (Prompt 5). Short on purpose: the three things the
 * brief asks for, plus the two notes that prevent the most common first-run
 * mistakes (same-device filming, loud earbuds).
 */

export function HelpScreen({ onBack }: { onBack(): void }) {
  return (
    <main className="help-screen">
      <div className="title-row">
        <h1>Help</h1>
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
      </div>

      <section aria-label="Echo and Shadow">
        <h2>Echo or Shadow?</h2>
        <p>
          <strong>Echo</strong> (the default) reads one piece aloud, then stays silent for a gap
          while you repeat it. Use it when you are learning the script, or when you want clean,
          separate takes you can edit together.
        </p>
        <p>
          <strong>Shadow</strong> keeps reading with no gaps, and you speak along with it. Use it
          for practice runs and for scripts you already know by heart. Pauses after paragraphs and
          chapters, and any repeats you set, still apply in Shadow.
        </p>
      </section>

      <section aria-label="Follow my voice">
        <h2>Follow my voice</h2>
        <p>
          With Gap set to <strong>Follow my voice</strong> (Echo mode only), the app waits for you
          instead of counting a fixed gap: it listens through your microphone and moves on when you
          have said the line. Nothing is recorded, and nothing leaves your device.
        </p>
        <h3>Setting the microphone up</h3>
        <ol>
          <li>Choose Gap → Follow my voice, then press “Turn on the microphone” and allow access.</li>
          <li>Pick your microphone in the list. An earpiece or headset mic works; so does the
            built-in one.</li>
          <li>Run the three checks: room noise, your level from where you will stand, and echo.</li>
          <li>If the echo check hears the app’s own voice, put on an earpiece — the microphone
            should only hear you.</li>
        </ol>
        <p>
          “How it checks” chooses between waiting for the sound of your voice to finish, or
          checking the actual words with on-device speech recognition. The word check downloads a
          recogniser model once (about 80 MB); after that it works offline.
        </p>
      </section>

      <section aria-label="Filming setup">
        <h2>Filming setup</h2>
        <p>
          <strong>Run the prompter on a different device from the camera.</strong> Filming on the
          same phone you prompt from often stops the audio when the camera app takes over, or
          switches the microphone to your earbuds. A tablet, laptop or a second phone beside the
          camera is far more reliable.
        </p>
        <p>
          <strong>Use one earbud,</strong> at a volume the camera’s microphone will not pick up.
          Two earbuds leak more, and a loud one earbud is enough to hear comfortably while
          recording. If you must use Bluetooth headphones, expect the microphone to switch to the
          headset and the sound quality to drop — an earpiece plus the device’s own microphone is
          better.
        </p>
      </section>

      <section aria-label="Your scripts and storage">
        <h2>Your scripts and storage</h2>
        <p>
          Scripts, their settings and your place in each one are stored on this device only.
          “My scripts” opens the list: create, rename, duplicate and delete (with undo) live there,
          along with export and import. Export writes everything to one file you can keep or move
          to another device; importing never overwrites anything without asking you first.
        </p>
        <p>
          If the device storage is full or blocked, the app says so and keeps your text on screen —
          export your scripts to free space.
        </p>
      </section>

      <section aria-label="Offline and updates">
        <h2>Offline and updates</h2>
        <p>
          After the first visit the app opens offline: the prompter speaks with your device’s own
          voices, which need no network. “Follow my voice” with word checking works offline once
          its model has downloaded once.
        </p>
        <p>
          When a new version is published, the app offers the update — it never reloads on its own,
          and never while a session is running.
        </p>
      </section>
    </main>
  );
}