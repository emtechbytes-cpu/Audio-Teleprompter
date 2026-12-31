/** The in-app help page: how to choose a mode, set up, and stay hands-free. */
import { MODES } from './modes';
import { VOICE_COMMAND_HELP } from './voiceCommands';
import Icon from './icons';

const WHEN: Record<(typeof MODES)[number]['id'], string> = {
  repeat: 'Best for clean, separate takes you can cut together.',
  follow: 'Best when your pace varies. It waits as long as you need, and reads the line again if you go quiet.',
  cue: 'Best when you nearly know the script. If you go blank, press Repeat to hear the whole line.',
  along: 'Best for scripts you already know, or for a warm-up run.',
};

export function HelpScreen({ onBack }: { onBack(): void }) {
  return (
    <main className="help">
      <header className="studio-top">
        <h1>
          <span>Help</span>
        </h1>
        <button type="button" className="btn" onClick={onBack}>
          Back to script
        </button>
      </header>

      <section>
        <h2>Set up to film</h2>
        <ol>
          <li>Paste your script and choose a mode.</li>
          <li>
            Wear one earbud, at a volume the camera cannot hear. Loud or double earbuds leak into the
            recording.
          </li>
          <li>
            Run this app on a different device from the camera. On one phone, the camera app often
            stops the voice or takes the microphone.
          </li>
          <li>Press Prepare voice. It records every line, and downloads the voice the first time.</li>
          <li>Press Start, and look at the lens. Say each line after you hear it.</li>
        </ol>
      </section>

      <section>
        <h2>Which mode?</h2>
        <dl>
          {MODES.map((mode) => (
            <div key={mode.id}>
              <dt>{mode.name}</dt>
              <dd>
                {mode.summary} {WHEN[mode.id]}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <h2>Hands-free</h2>
        <p>
          A presentation clicker works from across the room: forward is Next, back is Repeat. With
          Follow my voice set to “I say the right words”, you can also say these on their own:
        </p>
        <dl>
          {VOICE_COMMAND_HELP.map((command) => (
            <div key={command.say}>
              <dt>“{command.say}”</dt>
              <dd>{command.does}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <h2>Your own voice in your ear</h2>
        <p>
          With VoiceStudio open on this computer, go to “Voice and all settings”, connect it and choose
          a voice, such as your own cloned one. Then press Prepare voice. Every line is recorded before
          you film, so you can close VoiceStudio. After an edit, only the changed lines are recorded.
        </p>
      </section>

      <section>
        <h2>On your phone, in your pocket</h2>
        <p>
          Once every line is recorded, press “Send to phone”. The first time, it shows a code to scan
          and how to put the app on your Home Screen. After that, sent scripts appear on the phone when
          you open the app there. They play without this computer and without internet.
        </p>
        <p>
          Then choose Pocket mode on the phone, press Start and lock it. Your earbuds control it: one
          press pauses or carries on, two go to the next line, three say the line again. After the last
          line, one press starts another take.
        </p>
        <p>
          Pocket mode uses timed gaps. It does not listen, so Follow my voice becomes Repeat after me.
        </p>
      </section>

      <section>
        <h2>Follow my voice</h2>
        <p>
          Use an earpiece, so the microphone hears you and not the app. A Bluetooth headset's own
          microphone lowers the sound you hear, so pick your device's microphone if you can. Then run
          the test from where you will stand.
        </p>
        <p>
          “I finish talking” reacts to sound only. “I say the right words” checks the words with a
          recogniser that runs on this device. It is downloaded once (up to 290 MB on a
          computer, 40 MB on a phone) and understands English. Phones use a smaller recogniser, which
          may miss more words.
        </p>
      </section>

      <section>
        <h2>Your scripts</h2>
        <p>
          Everything you type or paste is saved by itself, and listed under My scripts. Press New for
          the next script, and come back to any of them later.
        </p>
        <p>
          Log in to have the same scripts on every device. They are then stored online, where only your
          account can open them. If you change the same script on two devices, both versions are kept.
          Voice recordings stay on each device: press Prepare voice once on each. Without logging in,
          scripts are saved on this device only.
        </p>
        <p>
          Once a script is prepared, the app opens and plays it without internet.
        </p>
      </section>

      <button type="button" className="btn btn-solid" onClick={onBack}>
        <Icon name="back" />
        Back to script
      </button>
    </main>
  );
}
