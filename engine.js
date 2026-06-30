/**
 * Pitchloom audio engine.
 * Owns all Tone.js / sequencing logic. Knows nothing about the DOM.
 * The UI talks to this through the public methods on window.SeqEngine
 * and listens for updates via SeqEngine.onStep / SeqEngine.onSampleLoaded.
 */
(function () {
    const STEPS = 16;
    const MAX_VOICES = 4;
    const RANDOM_SKIP_PROB = 0.06;
    const RANDOM_ADD_PROB = 0.04;

    const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10]; // natural minor scale degrees, semitones from root

    // Per-track level in dB, and the master limiter threshold that catches
    // overlapping hits from both tracks before they clip. Hand-tune these,
    // there's no square wired to them.
    const TRACK_GAIN_DB = { 1: -4, 2: -6 };
    const MASTER_LIMITER_THRESHOLD_DB = -3;

    let masterLimiter = null;
    function getMasterChain() {
        if (!masterLimiter) {
            masterLimiter = new Tone.Limiter(MASTER_LIMITER_THRESHOLD_DB).toDestination();
        }
        return masterLimiter;
    }

    function semitoneToNoteName(semitoneFromC4) {
        const octave = 4 + Math.floor(semitoneFromC4 / 12);
        const idx = ((semitoneFromC4 % 12) + 12) % 12;
        return NOTE_NAMES[idx] + octave;
    }

    function scaleNote(rootSemitone, degreeIndex) {
        const octaveShift = Math.floor(degreeIndex / 7);
        const degreeInOctave = ((degreeIndex % 7) + 7) % 7;
        const semitoneOffset = MINOR_STEPS[degreeInOctave] + octaveShift * 12;
        return semitoneToNoteName(rootSemitone + semitoneOffset);
    }

    // Bjorklund's algorithm for euclidean rhythms
    function euclid(steps, pulses) {
        if (pulses <= 0) return new Array(steps).fill(false);
        if (pulses >= steps) return new Array(steps).fill(true);
        let pattern = [];
        const counts = [];
        const remainders = [];
        let divisor = steps - pulses;
        remainders.push(pulses);
        let level = 0;
        while (true) {
            counts.push(Math.floor(divisor / remainders[level]));
            remainders.push(divisor % remainders[level]);
            divisor = remainders[level];
            level++;
            if (remainders[level] <= 1) break;
        }
        counts.push(divisor);

        function build(lvl) {
            if (lvl === -1) {
                pattern.push(false);
            } else if (lvl === -2) {
                pattern.push(true);
            } else {
                for (let i = 0; i < counts[lvl]; i++) build(lvl - 1);
                if (remainders[lvl] !== 0) build(lvl - 2);
            }
        }
        build(level);
        pattern = pattern.reverse();
        const firstHit = pattern.indexOf(true);
        if (firstHit > 0) pattern = pattern.slice(firstHit).concat(pattern.slice(0, firstHit));
        return pattern;
    }

    function makeTrack(defaultDensity, scaleDegreeOffset) {
        return {
            sampler: null,
            root: 0,
            density: defaultDensity,
            lenSec: 0.3,
            pattern: euclid(STEPS, defaultDensity),
            activeVoices: [],
            scaleDegreeOffset: scaleDegreeOffset
        };
    }

    function makeTrackWithMute(defaultDensity, scaleDegreeOffset) {
        const t = makeTrack(defaultDensity, scaleDegreeOffset);
        t.muted = false;
        return t;
    }

    const tracks = {
        1: makeTrackWithMute(7, 0),
        2: makeTrackWithMute(5, 7)
    };

    let currentStep = 0;
    let loop = null;
    let playing = false;

    let stepListeners = [];
    let loadListeners = [];

    function fireStepListeners(payload) {
        stepListeners.forEach((cb) => cb(payload));
    }
    function fireLoadListeners(payload) {
        loadListeners.forEach((cb) => cb(payload));
    }

    function triggerTrack(trackId, time) {
        const track = tracks[trackId];
        if (track.muted) return false;
        const now = Tone.now();
        track.activeVoices = track.activeVoices.filter((t) => t > now);
        if (track.activeVoices.length >= MAX_VOICES) return false;
        const degree = Math.floor(Math.random() * 7) + track.scaleDegreeOffset;
        const note = scaleNote(track.root, degree);
        track.sampler.triggerAttackRelease(note, track.lenSec, time);
        track.activeVoices.push(now + track.lenSec);
        return true;
    }

    function buildLoop() {
        return new Tone.Loop((time) => {
            const step = currentStep;
            const fired = {};
            [1, 2].forEach((trackId) => {
                const track = tracks[trackId];
                let isHit = track.pattern[step];
                if (isHit && Math.random() < RANDOM_SKIP_PROB) isHit = false;
                else if (!isHit && Math.random() < RANDOM_ADD_PROB) isHit = true;
                if (isHit) {
                    fired[trackId] = triggerTrack(trackId, time);
                } else {
                    fired[trackId] = false;
                }
            });
            Tone.Draw.schedule(() => {
                fireStepListeners({ step, fired });
            }, time);
            currentStep = (currentStep + 1) % STEPS;
        }, '16n');
    }

    const SeqEngine = {
        STEPS,
        MAX_VOICES,
        NOTE_NAMES,

        /** Load the sample directly from a URL (no file picker). Returns a Promise. */
        init(sampleUrl) {
            return Tone.start().then(() => {
                return new Promise((resolve) => {
                    let loadedCount = 0;
                    function onOneLoaded() {
                        loadedCount++;
                        if (loadedCount === 2) {
                            fireLoadListeners({ loaded: true });
                            resolve();
                        }
                    }
                    tracks[1].sampler = new Tone.Sampler({ urls: { C4: sampleUrl }, onload: onOneLoaded });
                    tracks[2].sampler = new Tone.Sampler({ urls: { C4: sampleUrl }, onload: onOneLoaded });
                    const master = getMasterChain();
                    [1, 2].forEach((trackId) => {
                        const gain = new Tone.Gain(Tone.dbToGain(TRACK_GAIN_DB[trackId]));
                        tracks[trackId].sampler.connect(gain);
                        gain.connect(master);
                    });
                });
            });
        },

        setMute(trackId, muted) {
            tracks[trackId].muted = muted;
        },

        isReady() {
            return !!(tracks[1].sampler && tracks[2].sampler);
        },

        setTempo(bpm) {
            Tone.Transport.bpm.value = bpm;
        },

        setRoot(trackId, semitone) {
            tracks[trackId].root = semitone;
        },

        setDensity(trackId, pulses) {
            tracks[trackId].density = pulses;
            tracks[trackId].pattern = euclid(STEPS, pulses);
        },

        setLength(trackId, seconds) {
            tracks[trackId].lenSec = seconds;
        },

        getPattern(trackId) {
            return tracks[trackId].pattern.slice();
        },

        getTrackState(trackId) {
            const t = tracks[trackId];
            return { root: t.root, density: t.density, lenSec: t.lenSec, pattern: t.pattern.slice() };
        },

        noteName(semitone) {
            return NOTE_NAMES[semitone];
        },

        async start() {
            await Tone.start();
            if (playing) return;
            if (!loop) loop = buildLoop();
            currentStep = 0;
            loop.start(0);
            Tone.Transport.start();
            playing = true;
        },

        stop() {
            if (!playing) return;
            Tone.Transport.stop();
            if (loop) loop.stop();
            currentStep = 0;
            playing = false;
        },

        isPlaying() {
            return playing;
        },

        /** cb receives { step, fired: {1: bool, 2: bool} } on every 16th note */
        onStep(cb) {
            stepListeners.push(cb);
        },

        /** cb receives { loaded: true } once both samplers finish loading */
        onSampleLoaded(cb) {
            loadListeners.push(cb);
        }
    };

    window.SeqEngine = SeqEngine;
})();