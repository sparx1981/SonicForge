import type { ExportTarget } from './engine.js';

export function exportGuide(id: string, target: ExportTarget) {
  if (target === 'web') return `# ${id} · Web Audio

Copy \`${id}.js\` into your game and import it as an ES module. Resume your game's shared audio context from a user gesture.

\`\`\`js
import { createSound, metadata } from './${id}.js';

await audioContext.resume();
const sound = createSound(audioContext, audioContext.destination);
sound.start();
// For continuous sounds, call sound.setParam(id, value) and sound.stop().
// See metadata.params for IDs, ranges, and saved defaults.
\`\`\`

Create a new instance for each one-shot trigger. Reuse the audio context across sounds.
`;
  if (target === 'android-oneshot') {
    const resource = id.replaceAll('-', '_') + '_01';
    const safeResource = /^[a-z]/.test(resource) ? resource : 'sfx_' + resource;
    return `# ${id} · Android one-shot

Copy one format for each variation into \`app/src/main/res/raw/\`. Rename the first file to \`${safeResource}.ogg\` to match this Kotlin example.

\`\`\`kotlin
val attrs = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_GAME)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
    .build()
val pool = SoundPool.Builder().setMaxStreams(8).setAudioAttributes(attrs).build()
pool.setOnLoadCompleteListener { player, sampleId, status ->
    if (status == 0) player.play(sampleId, 1f, 1f, 1, 0, 1f)
}
val soundId = pool.load(context, R.raw.${safeResource}, 1)
\`\`\`

For actual gameplay, track loaded IDs in the callback and call \`play\` when the game event fires. Release the pool when the game audio owner is destroyed.
`;
  }
  return `# ${id} · Android loop stems

Load the WAV files and read \`manifest.json\` for the sample rate, saved defaults, checkpoints, and loop boundaries. Loop PCM from loopStartFrame (inclusive) to loopEndFrame (exclusive). Use WAV for sample-accurate looping.

For a value between checkpoints A and B, compute t = (value − A) / (B − A). Mix the loops at cos(t × π/2) and sin(t × π/2), and smooth gain changes over several audio blocks. Clamp outside the range. Apply the manifest pitch ratio if your player supports resampling. Start at parameter.default and use the other saved values as a record of the settings baked into the stems.
`;
}
