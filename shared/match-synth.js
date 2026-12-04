export function makeSound(metadata) {
  return (ctx, destination, initial = {}) => {
    const values = Object.fromEntries(metadata.params.map(param => [param.id, initial[param.id] ?? param.default]));
    const output = ctx.createGain();
    const contour = ctx.createGain();
    output.gain.value = values.level;
    contour.gain.value = 0;
    contour.connect(output).connect(destination);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = values.brightness;
    filter.connect(contour);

    const body = ctx.createOscillator();
    const ring = ctx.createOscillator();
    const noise = ctx.createBufferSource();
    const buffer = ctx.createBuffer(1, Math.ceil(Math.min(metadata.durationSec, 2) * ctx.sampleRate), ctx.sampleRate);
    let seed = 5247;
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      samples[i] = seed / 2147483648 - 1;
    }
    noise.buffer = buffer;
    noise.loop = true;
    const clickFilter = ctx.createBiquadFilter();
    clickFilter.type = 'highpass';
    clickFilter.frequency.value = 1600;
    const click = ctx.createGain();
    const clickLevel = ctx.createGain();
    click.gain.value = 0;
    clickLevel.gain.value = values.transient * 0.15;
    noise.connect(clickFilter).connect(click).connect(clickLevel).connect(output);
    const bodyGain = ctx.createGain();
    const ringGain = ctx.createGain();
    const noiseGain = ctx.createGain();
    bodyGain.gain.value = values.body * 0.36;
    ringGain.gain.value = values.ring * 0.19;
    noiseGain.gain.value = values.noise * 0.30;
    const texture = ctx.createBiquadFilter();
    texture.type = metadata.noiseType ?? 'lowpass';
    texture.frequency.value = metadata.noiseFrequency ?? 14000;
    body.connect(bodyGain).connect(filter);
    ring.connect(ringGain).connect(filter);
    noise.connect(texture).connect(noiseGain).connect(filter);
    const continuous = metadata.mode === 'parametric';
    return {
      start(time = ctx.currentTime) {
        const endAttack = time + values.attack / 1000;
        body.frequency.setValueAtTime(values.pitch * values.drop, time);
        body.frequency.exponentialRampToValueAtTime(values.pitch, endAttack + 0.035);
        body.frequency.setValueAtTime(values.pitch, endAttack + 0.035);
        ring.frequency.value = values.pitch * 2.76;
        contour.gain.setValueAtTime(0, time);
        if (!metadata.envelope || continuous) {
          contour.gain.linearRampToValueAtTime(1, endAttack);
          contour.gain.setValueAtTime(1, endAttack);
        }
        click.gain.setValueAtTime(0, time);
        click.gain.linearRampToValueAtTime(1, time + 0.002);
        click.gain.exponentialRampToValueAtTime(0.0001, time + 0.014);
        click.gain.setValueAtTime(0, time + 0.015);
        body.start(time);
        ring.start(time);
        noise.start(time);
        if (!continuous) {
          const end = Math.min(time + metadata.durationSec, endAttack + values.decay / 1000);
          if (metadata.envelope) {
            const onset = metadata.envelopeAttack;
            metadata.envelope.forEach((value, index) => {
              const fraction = (index + 0.25) / metadata.envelope.length;
              const at = fraction <= onset ? time + (endAttack - time) * fraction / onset
                : endAttack + (end - endAttack) * (fraction - onset) / (1 - onset);
              contour.gain.linearRampToValueAtTime(value, at);
            });
            contour.gain.linearRampToValueAtTime(0, end);
          } else {
            contour.gain.exponentialRampToValueAtTime(0.0001, end);
          }
          body.stop(end);
          ring.stop(end);
          noise.stop(end);
        }
      },
      stop(time = ctx.currentTime) {
        output.gain.setTargetAtTime(0, time, 0.002);
        if (continuous) {
          body.stop(time + 0.015);
          ring.stop(time + 0.015);
          noise.stop(time + 0.015);
        }
      },
      setParam(id, value, rampSec = 0.03) {
        values[id] = value;
        const now = ctx.currentTime;
        const ramp = Math.max(0.001, rampSec / 3);
        if (id === 'pitch') {
          body.frequency.cancelScheduledValues(now);
          body.frequency.setTargetAtTime(value, now, ramp);
          ring.frequency.setTargetAtTime(value * 2.76, now, ramp);
        }
        if (id === 'brightness') filter.frequency.setTargetAtTime(value, now, ramp);
        if (id === 'body') bodyGain.gain.setTargetAtTime(value * 0.36, now, ramp);
        if (id === 'ring') ringGain.gain.setTargetAtTime(value * 0.19, now, ramp);
        if (id === 'noise') noiseGain.gain.setTargetAtTime(value * 0.30, now, ramp);
        if (id === 'transient') clickLevel.gain.setTargetAtTime(value * 0.15, now, ramp);
        if (id === 'level') output.gain.setTargetAtTime(value, now, ramp);
      },
    };
  };
}
