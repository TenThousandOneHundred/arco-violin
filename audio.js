// All times in the analysis engine are seconds on the audio clock.
// Score beat and duration are expressed in quarter notes.
const limit = (value, low, high) => Math.max(low, Math.min(high, value));
const frequencyOf = midi => 440 * 2 ** ((midi - 69) / 12);
const midiOf = hz => 69 + 12 * Math.log2(hz / 440);

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

// YIN's cumulative normalized difference suppresses the strong upper harmonics
// of a bowed string. Reuse scratch space across frames on mobile devices.
export function createPitchDetector(sampleRate, frameSize = 2048) {
  const step = Math.max(1, Math.floor(sampleRate / 22050));
  const rate = sampleRate / step;
  const signal = new Float32Array(Math.floor(frameSize / step));
  const maxLag = Math.min(Math.ceil(rate / 166), Math.floor(signal.length / 2) - 1);
  const minLag = Math.max(2, Math.floor(rate / 4200));
  const diff = new Float64Array(maxLag + 1);
  const width = signal.length - maxLag;
  return samples => {
    let energy = 0;
    for (let i = 0; i < signal.length; i++) {
      let value = 0;
      for (let j = 0; j < step; j++) value += samples[i * step + j];
      signal[i] = value / step;
      energy += signal[i] * signal[i];
    }
    const rms = Math.sqrt(energy / signal.length);
    const empty = {midi: null, confidence: 0, rms};
    if (rms < 0.0012 || width < 8) return empty;
    let cumulative = 0;
    diff[0] = 1;
    let found = 0;
    let best = minLag;
    for (let lag = 1; lag <= maxLag; lag++) {
      let total = 0;
      for (let i = 0; i < width; i++) {
        const delta = signal[i] - signal[i + lag];
        total += delta * delta;
      }
      cumulative += total;
      diff[lag] = cumulative > 0 ? total * lag / cumulative : 1;
      if (lag < minLag + 1) continue;
      if (diff[lag - 1] < diff[best]) best = lag - 1;
      if (diff[lag - 1] < 0.13 && diff[lag] >= diff[lag - 1]) {
        found = lag - 1;
        break;
      }
    }
    if (!found && best < maxLag && diff[best] < 0.22) found = best;
    if (!found) return empty;
    const left = diff[found - 1], right = diff[found + 1], center = diff[found];
    const curvature = left - 2 * center + right;
    const subLag = curvature > 0 ? limit((left - right) / (2 * curvature), -0.5, 0.5) : 0;
    const hz = rate / (found + subLag);
    return {midi: midiOf(hz), confidence: 1 - center, rms};
  };
}

function prepare(notes, bpm) {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error('Choose a positive practice tempo.');
  const events = notes.filter(n => Number.isFinite(n.beat) && Number.isFinite(n.duration) && n.duration > 0)
    .map(n => ({...n, midi: Array.isArray(n.midi) && n.midi.length === 1 ? n.midi[0] : n.midi}))
    .sort((a, b) => a.beat - b.beat);
  if (!events.length) throw new Error('This passage has no timed notes.');
  return events;
}

function eventAt(events, beat) {
  let low = 0, high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid].beat <= beat) low = mid + 1;
    else high = mid;
  }
  return events[Math.max(0, low - 1)];
}

function statusFor(pitchOK, rhythmOK) {
  if (pitchOK && rhythmOK) return 'correct';
  if (pitchOK) return 'rhythm';
  return rhythmOK ? 'pitch' : 'pitch-rhythm';
}

// Accept frames independently of the microphone, so the same score follower
// can be run against a recording with known notes and timing.
export class ScoreFollower {
  constructor(notes, bpm) {
    this.events = prepare(notes, bpm);
    this.secondsPerBeat = 60 / bpm;
    this.firstBeat = this.events[0].beat;
    this.endBeat = this.events.reduce((end, n) => Math.max(end, n.beat + n.duration), this.firstBeat);
    this.sounding = this.events.filter(n => n.midi != null);
    this.anchorBeat = this.firstBeat;
    this.anchorTime = 0;
    this.followTempo = this.secondsPerBeat;
    this.next = 0;
    this.results = [];
    this.noisy = new Map();
    this.lastVoiced = -Infinity;
    this.rmsPeak = 0;
    this.rmsValley = Infinity;
    this.bowDipped = false;
    this.signalStart = null;
  }

  beatAt(t) {
    return this.anchorBeat + (t - this.anchorTime) / this.followTempo;
  }

  updateClock(note, t) {
    const predicted = this.beatAt(t);
    const last = this.lastMatch;
    if (last && note.beat > last.beat) {
      const interval = (t - last.time) / (note.beat - last.beat);
      if (interval > this.secondsPerBeat * 0.74 && interval < this.secondsPerBeat * 1.32) {
        this.followTempo = this.followTempo * 0.78 + interval * 0.22;
      }
    }
    this.anchorBeat = predicted + (note.beat - predicted) * 0.65;
    this.anchorTime = t;
    this.lastMatch = {beat: note.beat, time: t};
  }

  absent(note) {
    const unclear = Array.isArray(note.midi) || (this.noisy.get(note.id) || 0) >= Math.min(0.09, note.duration * this.secondsPerBeat * 0.3);
    return {id: note.id, status: unclear ? 'unassessed' : 'missed', cents: null, timingMs: null};
  }

  grade(active) {
    const {note, onset, pitches} = active;
    if (pitches.length < 2) return {id: note.id, status: 'unassessed', cents: null, timingMs: null};
    // Trim the initial bow transient and take a robust center through vibrato.
    const stable = pitches.length > 6 ? pitches.slice(2) : pitches;
    const center = median(stable);
    const cents = Math.round((center - note.midi) * 100);
    const timingMs = Math.round(1000 * (onset - (note.beat - this.firstBeat) * this.secondsPerBeat));
    const pitchOK = Math.abs(cents) <= 35;
    const rhythmOK = Math.abs(timingMs) <= 1000 * limit(this.secondsPerBeat * 0.17, 0.07, 0.14);
    return {id: note.id, status: statusFor(pitchOK, rhythmOK), cents, timingMs};
  }

  closeActive() {
    if (this.active) this.results.push(this.grade(this.active));
    this.active = null;
    this.candidate = null;
    this.rmsPeak = 0;
    this.rmsValley = Infinity;
    this.bowDipped = false;
  }

  attack(t, midi, rms) {
    const position = this.beatAt(t);
    let best = -1, cost = Infinity;
    for (let i = this.next; i < Math.min(this.next + 6, this.sounding.length); i++) {
      const note = this.sounding[i];
      const delta = note.beat - position;
      // Do not translate notes played through a written rest into future notes.
      if (delta > 1.1 || delta * this.followTempo > 0.68) break;
      if (Array.isArray(note.midi)) {
        if (Math.abs(delta) < Math.min(0.3, note.duration / 2)) return;
        continue;
      }
      const pitchPenalty = Math.min(Math.abs(midi - note.midi) * 0.65, 1.7);
      const score = Math.abs(delta) + pitchPenalty + (i - this.next) * 0.12;
      if (score < cost) { cost = score; best = i; }
    }
    if (best < 0) return;
    const note = this.sounding[best];
    const secondsEarly = (note.beat - position) * this.followTempo;
    const pitchDistance = Math.abs(midi - note.midi);
    // A bow change or slide inside a held note is not evidence that a future
    // unrelated note has already begun. Wait for the pitch or beat to agree.
    if (secondsEarly > 0.15 && pitchDistance > 0.7) return;
    // If this is a later, repeated puff of the same pitch, require a real
    // re-attack near the next note. An amplitude swell inside a tie is common.
    if (this.active && Math.abs(midi - this.active.note.midi) < 0.65 &&
        note.beat - position > Math.min(0.32, note.duration * 0.55)) return;
    this.closeActive();
    while (this.next < best) this.results.push(this.absent(this.sounding[this.next++]));
    this.next = best + 1;
    this.active = {note, onset: t, pitches: [midi], center: midi};
    this.rmsPeak = rms;
    this.rmsValley = rms;
    if (pitchDistance <= 0.7) this.updateClock(note, t);
  }

  push(t, frame) {
    const {midi, confidence, rms} = frame;
    const dt = this.lastTime == null ? 0 : limit(t - this.lastTime, 0, 0.04);
    this.lastTime = t;
    const position = this.beatAt(t);
    const expected = eventAt(this.events, position);
    const voiced = Number.isFinite(midi) && confidence >= 0.78;
    if (!voiced && rms >= 0.002 && expected.midi != null && position < expected.beat + expected.duration) {
      this.noisy.set(expected.id, (this.noisy.get(expected.id) || 0) + dt);
    }
    // Close overdue notes, but keep a short late-attack window. An unresolved
    // microphone frame counts as uncertainty only where energy was observed.
    while (this.next < this.sounding.length) {
      const n = this.sounding[this.next];
      const lateBeat = n.beat + Math.max(0.3, Math.min(n.duration * 0.8, 0.8));
      if (position <= lateBeat) break;
      this.closeActive();
      this.results.push(this.absent(n));
      this.next++;
    }
    if (!voiced) {
      this.candidate = null;
      if (rms < 0.002 || this.signalStart == null) this.signalStart = rms < 0.002 ? null : t;
      if (t - this.lastVoiced > 0.06) this.closeActive();
      return;
    }
    const newBow = t - this.lastVoiced > 0.055;
    this.lastVoiced = t;
    if (expected.midi == null || Array.isArray(expected.midi)) {
      // Ignore the tail of the chord or room noise during rests. A distinct
      // pitch matching the entrance can still arrive just before the barline.
      const nextSingle = this.sounding[this.next];
      const nearEntrance = Number.isFinite(nextSingle?.midi) && Math.abs(midi - nextSingle.midi) < 0.7
        && position >= nextSingle.beat - Math.min(0.18, expected.duration / 3);
      if (!nearEntrance) {
        this.closeActive();
        return;
      }
    }
    const a = this.active;
    const pitchChanged = a && Math.abs(midi - a.center) > 0.72;
    if (pitchChanged && Math.abs(midi - a.note.midi) < 0.6 && Math.abs(a.center - a.note.midi) > 0.75
        && t - a.onset < Math.min(0.23, a.note.duration * this.followTempo * 0.6)) {
      // Keep a scratchy bow transient or the beginning of a slide with the
      // current note when its pitch then settles onto the written target.
      a.center = midi;
      a.pitches.push(midi);
      this.candidate = null;
      return;
    }
    let rearticulated = false;
    if (a) {
      this.rmsPeak = Math.max(rms, this.rmsPeak * Math.exp(-dt * 1.8));
      if (rms < this.rmsPeak * 0.60) this.bowDipped = true;
      this.rmsValley = this.bowDipped ? Math.min(rms, this.rmsValley) : rms;
      const nextPitch = this.sounding[this.next]?.midi;
      const repeatExpected = Number.isFinite(nextPitch) && Math.abs(nextPitch - midi) < 0.72;
      rearticulated = repeatExpected && this.bowDipped && t - a.onset > 0.09
        && Math.abs(position - this.sounding[this.next].beat) * this.followTempo < 0.15
        && rms > 1.65 * this.rmsValley && rms > this.rmsPeak * 0.50;
      if (rearticulated) { this.rmsValley = rms; this.bowDipped = false; }
    }
    if (!a || newBow || pitchChanged || rearticulated || this.candidate?.bow) {
      if (!this.candidate || Math.abs(midi - this.candidate.midi) > 0.65) {
        const onset = !a && this.signalStart != null ? Math.max(t - 0.045, this.signalStart) : t;
        this.candidate = {time: onset, midi, bow: newBow || rearticulated, frames: 1};
      } else {
        const c = this.candidate;
        c.frames++;
        if (c.frames >= 2 && t - c.time >= 0.012) {
          this.attack(c.time, (midi + c.midi) / 2, rms);
          this.candidate = null;
        }
      }
    } else if (a) {
      this.candidate = null;
      a.pitches.push(midi);
      a.center += limit(midi - a.center, -0.35, 0.35) * 0.10;
    }
    this.signalStart = null;
  }

  snapshot(t) {
    const beat = limit(this.beatAt(t), this.firstBeat, this.endBeat);
    const current = eventAt(this.events, beat);
    const results = this.active ? [...this.results, this.grade(this.active)] : [...this.results];
    return {phase: 'playing', beat, countdown: 0, noteId: current.id, results};
  }

  finish(complete = true) {
    this.closeActive();
    if (complete) {
      while (this.next < this.sounding.length) this.results.push(this.absent(this.sounding[this.next++]));
    }
    const assessed = this.results.filter(r => r.status !== 'unassessed');
    const percent = count => assessed.length ? Math.round(count * 100 / assessed.length) : null;
    return {
      results: [...this.results],
      pitchAccuracy: percent(assessed.filter(r => r.status === 'correct' || r.status === 'rhythm').length),
      rhythmAccuracy: percent(assessed.filter(r => r.status === 'correct' || r.status === 'pitch').length),
      coverage: this.results.length ? Math.round(assessed.length * 100 / this.results.length) : 0
    };
  }
}

function makeContext() {
  const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Audio) throw new Error('This browser does not support Web Audio.');
  return new Audio({latencyHint: 'interactive'});
}

function tone(context, midi, when, length, volume) {
  const oscillator = context.createOscillator(), envelope = context.createGain();
  const end = when + Math.max(0.025, length);
  oscillator.type = 'triangle';
  oscillator.frequency.value = frequencyOf(midi);
  envelope.gain.setValueAtTime(0.0001, when);
  envelope.gain.exponentialRampToValueAtTime(volume, when + Math.min(0.018, length / 4));
  envelope.gain.setValueAtTime(volume, Math.max(when + length / 4, end - 0.035));
  envelope.gain.exponentialRampToValueAtTime(0.0001, end);
  oscillator.connect(envelope).connect(context.destination);
  oscillator.start(when);
  oscillator.stop(end);
  oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
}

function makeClick(context) {
  // A short unpitched click avoids creating a violin-like metronome note.
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 0.014), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-6 * i / data.length) * 0.3;
  return when => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(when);
    source.onended = () => source.disconnect();
  };
}

async function session(options, practice) {
  const {notes, bpm, metronome = false, onUpdate = () => {}, onFinish = () => {}, onError = () => {}, signal} = options;
  const follower = new ScoreFollower(notes, bpm);
  const context = makeContext();
  const spb = follower.secondsPerBeat;
  const lead = practice ? limit(Math.round(options.countIn ?? 4), 0, 16) : 0;
  let stream, analyser, detect, samples, animation;
  let stopped = false, summary = null;
  function release() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(animation);
    stream?.getTracks().forEach(track => track.stop());
    signal?.removeEventListener('abort', stop);
    document.removeEventListener('visibilitychange', visibility);
    if (context.state !== 'closed') context.close().catch(() => {});
  }
  function stop() {
    if (!stopped) {
      if (practice) summary = follower.finish(false);
      release();
    }
    return summary;
  }
  function interrupt(message) {
    if (stopped) return;
    stop();
    onError(new Error(message));
  }
  function visibility() {
    if (document.hidden) interrupt('Practice paused when this page went into the background.');
  }
  signal?.addEventListener('abort', stop, {once: true});
  try {
    if (signal?.aborted) throw new DOMException('Practice cancelled.', 'AbortError');
    // Unlock speaker output while the initiating tap still has user activation.
    await context.resume();
    if (stopped) throw new DOMException('Practice cancelled.', 'AbortError');
    if (practice) {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access needs HTTPS or localhost and a supported browser.');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false}
      });
      if (stopped) {
        stream.getTracks().forEach(track => track.stop());
        throw new DOMException('Practice cancelled.', 'AbortError');
      }
      analyser = context.createAnalyser();
      analyser.fftSize = context.sampleRate > 60000 ? 4096 : 2048;
      samples = new Float32Array(analyser.fftSize);
      detect = createPitchDetector(context.sampleRate, samples.length);
      // Deliberately leave the microphone disconnected from speaker output.
      context.createMediaStreamSource(stream).connect(analyser);
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => interrupt('Microphone disconnected. Choose an input and try again.'), {once: true}));
    }
    if (stopped) throw new DOMException('Practice cancelled.', 'AbortError');
    const firstClick = context.currentTime + 0.06;
    const start = firstClick + lead * spb;
    const totalTime = (follower.endBeat - follower.firstBeat) * spb;
    const click = makeClick(context);
    let nextClick = -lead, nextTone = 0, lastDisplay = -Infinity, lastFrame = -Infinity;
    document.addEventListener('visibilitychange', visibility);
    function tick() {
      if (stopped) return;
      const now = context.currentTime;
      const t = now - start;
      const horizon = now + 0.14;
      while ((nextClick < 0 || (metronome && nextClick * spb < totalTime)) && start + nextClick * spb < horizon) {
        const when = start + nextClick++ * spb;
        if (when >= now - 0.015) click(Math.max(now, when));
      }
      if (!practice) {
        while (nextTone < follower.events.length) {
          const n = follower.events[nextTone];
          const when = start + (n.beat - follower.firstBeat) * spb;
          if (when > horizon) break;
          nextTone++;
          if (n.midi == null || when + n.duration * spb <= now) continue;
          const voices = Array.isArray(n.midi) ? n.midi : [n.midi];
          voices.filter(Number.isFinite).forEach(midi => tone(context, midi, Math.max(now, when), Math.max(0.03, when + n.duration * spb * 0.94 - Math.max(now, when)), 0.14 / Math.sqrt(voices.length)));
        }
      } else if (t >= 0 && t - lastFrame >= 0.009) {
        lastFrame = t;
        analyser.getFloatTimeDomainData(samples);
        // Use the midpoint of the captured analysis window as observation time.
        follower.push(Math.max(0, t - samples.length / (2 * context.sampleRate)), detect(samples));
      }
      const done = practice
        ? follower.beatAt(t - 0.12) >= follower.endBeat || t > totalTime * 1.6 + 2
        : t >= totalTime;
      if (done) {
        summary = practice ? follower.finish() : null;
        release();
        onFinish(summary);
        return;
      }
      if (now - lastDisplay >= 0.055) {
        lastDisplay = now;
        if (t < 0 && lead) {
          onUpdate({phase: 'count-in', beat: follower.firstBeat, countdown: Math.min(lead, Math.ceil(-t / spb)), noteId: null, results: []});
        } else onUpdate(follower.snapshot(Math.max(0, t)));
      }
      animation = requestAnimationFrame(tick);
    }
    animation = requestAnimationFrame(tick);
    return {stop};
  } catch (error) {
    release();
    throw error;
  }
}

export const startPractice = options => session(options, true);
export const previewPassage = options => session(options, false);
