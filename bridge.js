/**
 * Pitchloom bridge.
 * Reads state straight off the four playhtml elements (sq1..sq4) and drives
 * SeqEngine. No sliders, no extra UI: the squares ARE the interface.
 *
 * Mapping:
 *   sq1  can-toggle  -> play / stop
 *   sq2  can-toggle  -> mute / unmute track 2
 *   sq3  can-spin    -> track 1 density (rotation angle -> 1..16 pulses)
 *   sq4  can-move x  -> track 2 density (horizontal drag -> 1..16 pulses)
 *   sq4  can-move y  -> global tempo (vertical drag -> tempoMin..tempoMax bpm)
 *
 * Hardcoded (no square controls these):
 */
const CONFIG = {
    sampleUrl: './pianoC.mp3',
    tempoMin: 30,
    tempoMax: 110,
    root1: 0,   // C
    root2: 0,   // C
    length1: 0.4,
    length2: 0.3,
    steps: 16
};

(function () {
    const sq1 = document.getElementById('sq1');
    const sq2 = document.getElementById('sq2');
    const sq3 = document.getElementById('sq3');
    const sq4 = document.getElementById('sq4');
    const row = document.getElementById('image-row') || sq4.closest('.image-row');

    let engineReady = false;

    function isToggledOn(el) {
        return el.classList.contains('toggled') || el.classList.contains('clicked');
    }

    function readRotationDeg(el) {
        const t = getComputedStyle(el).transform;
        if (!t || t === 'none') return 0;
        const m = t.match(/matrix\(([^)]+)\)/);
        if (!m) return 0;
        const parts = m[1].split(',').map(parseFloat);
        const a = parts[0];
        const b = parts[1];
        let deg = Math.atan2(b, a) * (180 / Math.PI);
        if (deg < 0) deg += 360;
        return deg;
    }

    function readDragFraction(el, container) {
        const elRect = el.getBoundingClientRect();
        const cRect = container.getBoundingClientRect();
        const usableX = cRect.width - elRect.width;
        const usableY = cRect.height - elRect.height;
        const fx = usableX > 0 ? (elRect.left - cRect.left) / usableX : 0;
        const fy = usableY > 0 ? (elRect.top - cRect.top) / usableY : 0;
        return {
            x: Math.min(1, Math.max(0, fx)),
            y: Math.min(1, Math.max(0, fy))
        };
    }

    function angleToDensity(deg) {
        return 1 + Math.round((deg / 360) * (CONFIG.steps - 1));
    }

    function fractionToDensity(frac) {
        return 1 + Math.round(frac * (CONFIG.steps - 1));
    }

    function fractionToTempo(frac) {
        return Math.round(CONFIG.tempoMin + frac * (CONFIG.tempoMax - CONFIG.tempoMin));
    }

    // --- sq1: play / stop ---
    let sq1WasOn = isToggledOn(sq1);
    function checkPlayToggle() {
        const on = isToggledOn(sq1);
        if (on !== sq1WasOn) {
            sq1WasOn = on;
            if (!engineReady) return;
            if (on) SeqEngine.start();
            else SeqEngine.stop();
        }
    }
    new MutationObserver(checkPlayToggle).observe(sq1, { attributes: true, attributeFilter: ['class'] });

    // --- sq2: mute track 2 ---
    let sq2WasOn = isToggledOn(sq2);
    function checkMuteToggle() {
        const on = isToggledOn(sq2);
        if (on !== sq2WasOn) {
            sq2WasOn = on;
            if (!engineReady) return;
            SeqEngine.setMute(2, on);
        }
    }
    new MutationObserver(checkMuteToggle).observe(sq2, { attributes: true, attributeFilter: ['class'] });

    // --- sq3 / sq4: continuous density via animation frame polling ---
    let lastDensity1 = null;
    let lastDensity2 = null;
    let lastTempo = null;
    function pollContinuous() {
        if (engineReady) {
            const d1 = angleToDensity(readRotationDeg(sq3));
            if (d1 !== lastDensity1) {
                lastDensity1 = d1;
                SeqEngine.setDensity(1, d1);
            }
            if (row) {
                const frac = readDragFraction(sq4, row);
                const d2 = fractionToDensity(frac.x);
                if (d2 !== lastDensity2) {
                    lastDensity2 = d2;
                    SeqEngine.setDensity(2, d2);
                }
                const tempo = fractionToTempo(frac.y);
                if (tempo !== lastTempo) {
                    lastTempo = tempo;
                    SeqEngine.setTempo(tempo);
                }
            }
        }
        requestAnimationFrame(pollContinuous);
    }
    requestAnimationFrame(pollContinuous);

    // --- one-time audio unlock on first interaction with any square ---
    let unlocked = false;
    function unlock() {
        if (unlocked) return;
        unlocked = true;
        Tone.start();
    }
    [sq1, sq2, sq3, sq4].forEach((el) => el.addEventListener('pointerdown', unlock, { once: true }));

    // --- boot the engine ---
    SeqEngine.init(CONFIG.sampleUrl).then(() => {
        SeqEngine.setRoot(1, CONFIG.root1);
        SeqEngine.setRoot(2, CONFIG.root2);
        SeqEngine.setLength(1, CONFIG.length1);
        SeqEngine.setLength(2, CONFIG.length2);
        SeqEngine.setDensity(1, angleToDensity(readRotationDeg(sq3)));
        if (row) {
            const frac = readDragFraction(sq4, row);
            SeqEngine.setDensity(2, fractionToDensity(frac.x));
            SeqEngine.setTempo(fractionToTempo(frac.y));
        } else {
            SeqEngine.setTempo(CONFIG.tempoMin);
        }
        SeqEngine.setMute(2, isToggledOn(sq2));
        engineReady = true;
        if (isToggledOn(sq1)) SeqEngine.start();
    });
})();