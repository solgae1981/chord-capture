(function (global) {
  'use strict';

  const SHARP_KEY_NAMES_MAJOR = [
    'C', 'D flat', 'D', 'E flat', 'E', 'F',
    'F#', 'G', 'A flat', 'A', 'B flat', 'B',
  ];
  const FLAT_KEY_FLAGS_MAJOR = [
    false, true, false, true, false, true,
    false, false, true, false, true, false,
  ];

  const SHARP_KEY_NAMES_MINOR = [
    'C', 'C#', 'D', 'E flat', 'E', 'F',
    'F#', 'G', 'G#', 'A', 'B flat', 'B',
  ];
  const FLAT_KEY_FLAGS_MINOR = [
    true, false, true, true, false, true,
    false, true, false, false, true, false,
  ];

  const KOREAN_ROOTS_SHARP = [
    '씨', '씨 샵', '디', '디 샵', '이', '에프',
    '에프 샵', '지', '지 샵', '에이', '에이 샵', '비',
  ];
  const KOREAN_ROOTS_FLAT = [
    '씨', '디 플랫', '디', '이 플랫', '이', '에프',
    '지 플랫', '지', '에이 플랫', '에이', '비 플랫', '비',
  ];

  const KOREAN_QUALITIES = {
    '': '',
    'm': '마이너',
    '7': '세븐',
    'm7': '마이너 세븐',
    'maj7': '메이저 세븐',
    'sus4': '서스 포',
  };

  const TIME_SIGNATURE_LABELS = {
    '4/4': '4분의 4박자',
    '3/4': '4분의 3박자',
    '6/8': '8분의 6박자',
  };

  const KNOWN_MEDIA_EXTS = new Set([
    '.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac', '.wma',
    '.aiff', '.aif', '.opus', '.mp4', '.mov', '.mkv', '.webm',
    '.avi', '.m4v', '.wmv', '.flv', '.mpeg', '.mpg', '.3gp', '.ts',
  ]);

  const QUALITY_INTERVALS = {
    '': [0, 4, 7],
    'm': [0, 3, 7],
    '7': [0, 4, 7, 10],
    'm7': [0, 3, 7, 10],
    'maj7': [0, 4, 7, 11],
    'sus4': [0, 5, 7],
  };

  const CHORD_DEFINITIONS = [
    ['', [0, 4, 7], 1.00],
    ['m', [0, 3, 7], 1.00],
    ['7', [0, 4, 7, 10], 0.93],
    ['m7', [0, 3, 7, 10], 0.93],
    ['maj7', [0, 4, 7, 11], 0.89],
    ['sus4', [0, 5, 7], 0.85],
  ];

  // 72개 코드 템플릿 사전 구축
  const CHORD_IDS = [];
  const CHORD_TEMPLATE_VECS = [];
  const CHORD_TEMPLATE_MAP = Object.create(null);
  const CHORD_BIASES = [];
  const CHORD_ROOTS = [];
  const CHORD_SUFFIXES = [];
  const CHORD_TONE_SETS = [];
  const CHORD_THIRDS = [];
  const CHORD_FIFTHS = [];
  const CHORD_IS_SUS4 = [];
  const CHORD_SEVENTH_PC = [];

  (function initChordTemplates() {
    for (let rootIdx = 0; rootIdx < 12; rootIdx++) {
      for (let d = 0; d < CHORD_DEFINITIONS.length; d++) {
        const suffix = CHORD_DEFINITIONS[d][0];
        const intervals = CHORD_DEFINITIONS[d][1];
        const bias = CHORD_DEFINITIONS[d][2];
        const vec = new Float64Array(12);
        let normSq = 0.0;
        const toneSet = new Set();
        for (let idx = 0; idx < intervals.length; idx++) {
          const pc = (rootIdx + intervals[idx]) % 12;
          const weight = idx === 0 ? 1.25 : (idx === 1 ? 1.1 : 1.0);
          vec[pc] = weight;
          normSq += weight * weight;
          toneSet.add(pc);
        }
        const invNorm = 1.0 / Math.sqrt(normSq);
        for (let pc = 0; pc < 12; pc++) {
          vec[pc] *= invNorm;
        }
        const cid = [rootIdx, suffix];
        const key = rootIdx + ':' + suffix;
        CHORD_IDS.push(cid);
        CHORD_TEMPLATE_VECS.push(vec);
        CHORD_TEMPLATE_MAP[key] = vec;
        CHORD_BIASES.push(bias);
        CHORD_ROOTS.push(rootIdx);
        CHORD_SUFFIXES.push(suffix);
        CHORD_TONE_SETS.push(toneSet);
        const thirdIv = (suffix === 'm' || suffix === 'm7') ? 3 : (suffix === 'sus4' ? 5 : 4);
        CHORD_THIRDS.push((rootIdx + thirdIv) % 12);
        CHORD_FIFTHS.push((rootIdx + 7) % 12);
        CHORD_IS_SUS4.push(suffix === 'sus4');
        const sevPc = (suffix === '7' || suffix === 'm7')
          ? ((rootIdx + 10) % 12)
          : (suffix === 'maj7' ? ((rootIdx + 11) % 12) : -1);
        CHORD_SEVENTH_PC.push(sevPc);
      }
    }
  })();

  const N_CHORDS = CHORD_IDS.length; // 72

  // 72x72 화성 전이 보정 행렬
  const HARMONIC_TRANS_BONUS = new Float64Array(N_CHORDS * N_CHORDS);
  (function initHarmonicTransition() {
    for (let i = 0; i < N_CHORDS; i++) {
      const r1 = CHORD_ROOTS[i];
      const s1 = CHORD_SUFFIXES[i];
      for (let j = 0; j < N_CHORDS; j++) {
        if (i === j) continue;
        const r2 = CHORD_ROOTS[j];
        const s2 = CHORD_SUFFIXES[j];
        let bonus = 0.0;
        if (r1 === r2) {
          if (s1 === 'sus4' && (s2 === '' || s2 === '7')) {
            bonus = 0.015;
          } else {
            bonus = -0.045;
          }
        } else {
          const diffDown = (r1 - r2 + 12) % 12;
          if (diffDown === 7) {
            bonus = 0.024;
          } else if (diffDown === 2 || diffDown === 5 || diffDown === 10 || diffDown === 3 || diffDown === 9) {
            bonus = 0.010;
          }
        }
        HARMONIC_TRANS_BONUS[i * N_CHORDS + j] = bonus;
      }
    }
  })();

  const DIATONIC_BONUS_CACHE = Object.create(null);

  function getDiatonicChordBonuses(keyRoot, keyMode) {
    const kRoot = ((keyRoot % 12) + 12) % 12;
    const cacheKey = kRoot + ':' + keyMode;
    if (DIATONIC_BONUS_CACHE[cacheKey]) {
      return DIATONIC_BONUS_CACHE[cacheKey];
    }

    let scaleIvs;
    const borrowed = new Set();
    const secDomRoots = new Set();

    if (keyMode === 'minor') {
      scaleIvs = [0, 2, 3, 5, 7, 8, 10];
      borrowed.add(((kRoot + 5) % 12) + ':');
      borrowed.add(((kRoot + 1) % 12) + ':');
      borrowed.add(((kRoot + 1) % 12) + ':maj7');
      secDomRoots.add((kRoot + 0) % 12);
      secDomRoots.add((kRoot + 2) % 12);
      secDomRoots.add((kRoot + 5) % 12);
      secDomRoots.add((kRoot + 10) % 12);
    } else {
      scaleIvs = [0, 2, 4, 5, 7, 9, 11];
      borrowed.add(((kRoot + 5) % 12) + ':m');
      borrowed.add(((kRoot + 5) % 12) + ':m7');
      borrowed.add(((kRoot + 8) % 12) + ':');
      borrowed.add(((kRoot + 8) % 12) + ':maj7');
      borrowed.add(((kRoot + 10) % 12) + ':');
      borrowed.add(((kRoot + 3) % 12) + ':');
      secDomRoots.add((kRoot + 9) % 12);
      secDomRoots.add((kRoot + 11) % 12);
      secDomRoots.add((kRoot + 0) % 12);
      secDomRoots.add((kRoot + 2) % 12);
      secDomRoots.add((kRoot + 4) % 12);
    }

    const diatonicPcs = new Set();
    for (let i = 0; i < scaleIvs.length; i++) {
      diatonicPcs.add((kRoot + scaleIvs[i]) % 12);
    }

    const bonuses = new Float64Array(N_CHORDS);
    for (let idx = 0; idx < N_CHORDS; idx++) {
      const r = CHORD_ROOTS[idx];
      const s = CHORD_SUFFIXES[idx];
      const tones = CHORD_TONE_SETS[idx];
      let isSubset = true;
      tones.forEach(function (pc) {
        if (!diatonicPcs.has(pc)) {
          isSubset = false;
        }
      });
      if (isSubset) {
        bonuses[idx] = 0.075;
      } else if (keyMode === 'minor' && r === (kRoot + 7) % 12 && (s === '' || s === '7')) {
        bonuses[idx] = 0.070;
      } else if (borrowed.has(r + ':' + s)) {
        bonuses[idx] = 0.025;
      } else if (secDomRoots.has(r) && (s === '' || s === '7')) {
        bonuses[idx] = 0.028;
      }
    }

    DIATONIC_BONUS_CACHE[cacheKey] = bonuses;
    return bonuses;
  }

  // Krumhansl-Schmuckler 키 프로파일
  const KS_MAJOR = (function () {
    const p = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const n = Math.sqrt(p.reduce(function (a, b) { return a + b * b; }, 0));
    return Float64Array.from(p.map(function (v) { return v / n; }));
  })();

  const KS_MINOR = (function () {
    const p = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    const n = Math.sqrt(p.reduce(function (a, b) { return a + b * b; }, 0));
    return Float64Array.from(p.map(function (v) { return v / n; }));
  })();

  function getKeyInfo(rootIdx, mode) {
    const r = ((Math.trunc(rootIdx) % 12) + 12) % 12;
    if (mode === 'minor') {
      return { keyName: SHARP_KEY_NAMES_MINOR[r] + ' minor', useFlats: FLAT_KEY_FLAGS_MINOR[r] };
    }
    return { keyName: SHARP_KEY_NAMES_MAJOR[r] + ' major', useFlats: FLAT_KEY_FLAGS_MAJOR[r] };
  }

  function getKoreanKeyName(rootIdx, mode) {
    const r = ((Math.trunc(rootIdx) % 12) + 12) % 12;
    const info = getKeyInfo(r, mode);
    const rootKor = info.useFlats ? KOREAN_ROOTS_FLAT[r] : KOREAN_ROOTS_SHARP[r];
    const modeKor = mode === 'minor' ? '마이너' : '메이저';
    return rootKor + ' ' + modeKor;
  }

  function getKeyOptionsForMode(mode, origRoot) {
    const r0 = ((Math.trunc(origRoot) % 12) + 12) % 12;
    const origName = getKeyInfo(r0, mode).keyName;
    const options = [
      {
        value: 'original',
        label: '원본 조성 그대로 (' + origName + ')',
        key_name: origName,
      },
    ];
    for (let r = 0; r < 12; r++) {
      if (r === r0) continue;
      const kName = getKeyInfo(r, mode).keyName;
      options.push({
        value: String(r),
        label: kName,
        key_name: kName,
      });
    }
    return options;
  }

  function chordToKorean(chordId, useFlats) {
    if (!chordId) {
      return '코드 없음';
    }
    const rootIdx = chordId[0];
    const suffix = chordId[1];
    const rootKor = useFlats ? KOREAN_ROOTS_FLAT[rootIdx] : KOREAN_ROOTS_SHARP[rootIdx];
    const qualKor = KOREAN_QUALITIES[suffix] || '';
    return qualKor ? (rootKor + ' ' + qualKor) : rootKor;
  }

  function l2Norm(vec) {
    let s = 0.0;
    for (let i = 0; i < vec.length; i++) s += vec[i] * vec[i];
    return Math.sqrt(s);
  }

  function normalizeL2(vec) {
    const out = new Float64Array(vec.length);
    const n = l2Norm(vec);
    if (n > 1e-8) {
      const inv = 1.0 / n;
      for (let i = 0; i < vec.length; i++) out[i] = vec[i] * inv;
    }
    return out;
  }

  function medianOfArray(arr) {
    const n = arr.length;
    if (n === 0) return 0.0;
    const copy = Array.from(arr).sort(function (a, b) { return a - b; });
    const mid = n >> 1;
    return (n & 1) ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid]);
  }

  function percentileOfArray(arr, p) {
    const n = arr.length;
    if (n === 0) return 0.0;
    const copy = Array.from(arr).sort(function (a, b) { return a - b; });
    const pos = (p / 100.0) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(n - 1, Math.ceil(pos));
    const frac = pos - lo;
    return copy[lo] + (copy[hi] - copy[lo]) * frac;
  }

  function detectKey(chromaMean) {
    const norm = l2Norm(chromaMean) + 1e-8;
    const normChroma = new Float64Array(12);
    for (let i = 0; i < 12; i++) normChroma[i] = chromaMean[i] / norm;

    let bestScore = -1.0;
    let bestRoot = 0;
    let bestMode = 'major';

    for (let i = 0; i < 12; i++) {
      let scoreMaj = 0.0;
      let scoreMin = 0.0;
      for (let pc = 0; pc < 12; pc++) {
        const srcIdx = (pc - i + 12) % 12;
        scoreMaj += normChroma[pc] * KS_MAJOR[srcIdx];
        scoreMin += normChroma[pc] * KS_MINOR[srcIdx];
      }
      if (scoreMaj > bestScore) {
        bestScore = scoreMaj;
        bestRoot = i;
        bestMode = 'major';
      }
      if (scoreMin > bestScore) {
        bestScore = scoreMin;
        bestRoot = i;
        bestMode = 'minor';
      }
    }

    const info = getKeyInfo(bestRoot, bestMode);
    return {
      keyName: info.keyName,
      useFlats: info.useFlats,
      root: bestRoot,
      mode: bestMode,
    };
  }

  function extrapolateBeatGrid(beatFrames, nFrames) {
    if (!beatFrames || beatFrames.length === 0) {
      return [];
    }
    const unique = Array.from(new Set(beatFrames.map(function (f) {
      return Math.max(0, Math.min(nFrames - 1, Math.round(f)));
    }))).sort(function (a, b) { return a - b; });

    if (unique.length < 2) {
      return unique;
    }

    const posDiffs = [];
    for (let i = 1; i < unique.length; i++) {
      const d = unique[i] - unique[i - 1];
      if (d > 0) posDiffs.push(d);
    }
    let medianStep = posDiffs.length > 0 ? medianOfArray(posDiffs) : 20.0;
    if (medianStep < 2.0) medianStep = 20.0;

    let frames = unique.map(function (v) { return Number(v); });

    // 앞쪽 확장
    const prefix = [];
    let cur = frames[0] - medianStep;
    while (cur >= 0) {
      prefix.push(cur);
      cur -= medianStep;
    }
    if (prefix.length > 0) {
      prefix.reverse();
      if (prefix[0] > medianStep * 0.45) {
        prefix.unshift(0.0);
      }
      frames = prefix.concat(frames);
    } else if (frames[0] > medianStep * 0.45) {
      frames.unshift(0.0);
    }

    // 뒤쪽 확장
    cur = frames[frames.length - 1] + medianStep;
    while (cur <= nFrames - 1) {
      frames.push(cur);
      cur += medianStep;
    }
    if ((nFrames - 1) - frames[frames.length - 1] > medianStep * 0.45) {
      frames.push(nFrames - 1);
    }

    return Array.from(new Set(frames.map(function (v) {
      return Math.max(0, Math.min(nFrames - 1, Math.round(v)));
    }))).sort(function (a, b) { return a - b; });
  }

  // 행 우선 (12 x nFrames) 크로마에서 [f0, f1) 구간의 음별 중앙값 벡터 계산
  function sliceChromaMedian(chromaFlat, nFrames, f0, f1) {
    const end = Math.min(f1, nFrames);
    const count = Math.max(0, end - f0);
    const vec = new Float64Array(12);
    if (count <= 0) return vec;
    const tmp = new Float64Array(count);
    for (let pc = 0; pc < 12; pc++) {
      const rowOff = pc * nFrames;
      for (let j = 0; j < count; j++) {
        tmp[j] = chromaFlat[rowOff + f0 + j];
      }
      tmp.sort();
      const mid = count >> 1;
      vec[pc] = (count & 1) ? tmp[mid] : 0.5 * (tmp[mid - 1] + tmp[mid]);
    }
    return vec;
  }

  function computeBeatFeatures(beatFrames, onsetEnv, lowOnsetEnv, chromaFlat, rms, nFrames) {
    const nBeats = beatFrames.length - 1;
    if (nBeats <= 0) {
      return {
        nBeats: 0,
        accents: new Float64Array(0),
        harmChanges: new Float64Array(0),
        beatRms: new Float64Array(0),
        beatChromas: [],
      };
    }

    const accents = new Float64Array(nBeats);
    const harmChanges = new Float64Array(nBeats);
    const beatRms = new Float64Array(nBeats);
    const beatChromas = new Array(nBeats);

    const nOnset = onsetEnv.length;
    const nLow = lowOnsetEnv.length;
    const nRms = rms.length;

    for (let i = 0; i < nBeats; i++) {
      const f0 = beatFrames[i];
      let f1 = beatFrames[i + 1];
      if (f1 <= f0) f1 = Math.min(f0 + 1, nFrames);

      const w0 = Math.max(0, f0 - 1);
      const w1 = Math.min(nOnset, f0 + 3);
      let oVal = 0.0;
      for (let t = w0; t < w1; t++) {
        if (onsetEnv[t] > oVal) oVal = onsetEnv[t];
      }

      const lw1 = Math.min(nLow, f0 + 3);
      let loVal = 0.0;
      for (let t = w0; t < lw1; t++) {
        if (lowOnsetEnv[t] > loVal) loVal = lowOnsetEnv[t];
      }
      accents[i] = 0.45 * oVal + 0.55 * loVal;

      const r1 = Math.min(f1, nRms);
      if (r1 > f0) {
        let rSum = 0.0;
        for (let t = f0; t < r1; t++) rSum += rms[t];
        beatRms[i] = rSum / (r1 - f0);
      }

      beatChromas[i] = sliceChromaMedian(chromaFlat, nFrames, f0, f1);
    }

    for (let i = 0; i < nBeats; i++) {
      if (i === 0) {
        harmChanges[i] = 0.5;
      } else {
        const vPrev = beatChromas[i - 1];
        const vCurr = beatChromas[i];
        const nPrev = l2Norm(vPrev);
        const nCurr = l2Norm(vCurr);
        if (nPrev > 1e-6 && nCurr > 1e-6) {
          let dot = 0.0;
          for (let pc = 0; pc < 12; pc++) dot += (vPrev[pc] / nPrev) * (vCurr[pc] / nCurr);
          harmChanges[i] = Math.max(0.0, 1.0 - dot);
        }
      }
    }

    let maxAcc = 0.0;
    let maxHc = 0.0;
    for (let i = 0; i < nBeats; i++) {
      if (accents[i] > maxAcc) maxAcc = accents[i];
      if (harmChanges[i] > maxHc) maxHc = harmChanges[i];
    }
    if (maxAcc > 1e-8) {
      for (let i = 0; i < nBeats; i++) accents[i] /= maxAcc;
    }
    if (maxHc > 1e-8) {
      for (let i = 0; i < nBeats; i++) harmChanges[i] /= maxHc;
    }

    return {
      nBeats: nBeats,
      accents: accents,
      harmChanges: harmChanges,
      beatRms: beatRms,
      beatChromas: beatChromas,
    };
  }

  function resolveDoubleTimeBeats(dsp, feat, tempoVal, beatFrames) {
    if (tempoVal < 136.0 || beatFrames.length < 16) {
      return { tempo: tempoVal, beatFrames: beatFrames };
    }

    const bfExt = extrapolateBeatGrid(beatFrames, feat.nFrames);
    const bf = computeBeatFeatures(
      bfExt, feat.onsetEnv, feat.lowOnsetEnv, feat.chroma, feat.rms, feat.nFrames
    );
    if (bf.nBeats < 8) {
      return { tempo: tempoVal, beatFrames: beatFrames };
    }

    // 8분의 6박자(3+3 복합박자) 구조가 뚜렷한 빠른 8분음표 그리드는 2배속으로 오인해 반감하지 않음
    if (detectTimeSignature(bf.accents, bf.harmChanges, tempoVal) === '6/8') {
      return { tempo: tempoVal, beatFrames: beatFrames };
    }

    let a0 = 0, a1 = 0, c0 = 0, c1 = 0, h0 = 0, h1 = 0;
    for (let i = 0; i < bf.nBeats; i++) {
      if ((i & 1) === 0) {
        a0 += bf.accents[i];
        h0 += bf.harmChanges[i];
        c0++;
      } else {
        a1 += bf.accents[i];
        h1 += bf.harmChanges[i];
        c1++;
      }
    }
    a0 /= Math.max(1, c0);
    a1 /= Math.max(1, c1);
    h0 /= Math.max(1, c0);
    h1 /= Math.max(1, c1);

    const aRatio = Math.max(a0, a1) / (Math.min(a0, a1) + 1e-8);
    const hRatio = Math.max(h0, h1) / (Math.min(h0, h1) + 1e-8);

    const halfRes = dsp.beatTrack(feat.percOnsetEnv, feat.sr, feat.hopLength, 85.0);
    const ratio = halfRes.tempo / (tempoVal + 1e-8);
    if (ratio >= 0.42 && ratio <= 0.58 && halfRes.beatFrames.length >= 8) {
      if (feat.percRatio < 0.24 || hRatio >= 1.45 || aRatio >= 1.35) {
        return { tempo: halfRes.tempo, beatFrames: halfRes.beatFrames };
      }
    }

    return { tempo: tempoVal, beatFrames: beatFrames };
  }

  function detectTimeSignature(accents, harmChanges, tempoVal) {
    const nBeats = accents.length;
    if (nBeats < 12) return '4/4';

    const combined = new Float64Array(nBeats);
    let mean = 0.0;
    for (let i = 0; i < nBeats; i++) {
      combined[i] = 0.55 * accents[i] + 0.45 * harmChanges[i];
      mean += combined[i];
    }
    mean /= nBeats;
    let energy = 0.0;
    for (let i = 0; i < nBeats; i++) {
      combined[i] -= mean;
      energy += combined[i] * combined[i];
    }
    if (energy < 1e-8) return '4/4';

    function periodScore(period) {
      if (nBeats < period * 3) return 0.0;
      let ac1Sum = 0.0;
      for (let i = 0; i < nBeats - period; i++) {
        ac1Sum += combined[i] * combined[i + period];
      }
      const ac1 = ac1Sum / energy;

      let ac2 = ac1;
      if (nBeats >= period * 4) {
        let ac2Sum = 0.0;
        for (let i = 0; i < nBeats - 2 * period; i++) {
          ac2Sum += combined[i] * combined[i + 2 * period];
        }
        ac2 = ac2Sum / energy;
      }

      let bestP = -1e18;
      let sumP = 0.0;
      for (let p = 0; p < period; p++) {
        let acc = 0.0;
        let cnt = 0;
        for (let i = p; i < nBeats; i += period) {
          acc += accents[i] + harmChanges[i];
          cnt++;
        }
        const m = cnt > 0 ? acc / cnt : 0.0;
        sumP += m;
        if (m > bestP) bestP = m;
      }
      const otherMean = (sumP - bestP) / Math.max(1, period - 1);
      const contrast = Math.max(0.0, bestP - otherMean);
      return 0.55 * (0.65 * ac1 + 0.35 * ac2) + 0.45 * contrast;
    }

    const score4 = periodScore(4);
    const score3 = periodScore(3);
    const score6 = periodScore(6);

    if (score3 > Math.max(score4 * 1.15, 0.08)) {
      if (tempoVal >= 135.0 || score6 > score3 * 1.08) {
        return '6/8';
      }
      return '3/4';
    }
    if (score6 > Math.max(score4 * 1.18, score3 * 1.05, 0.08)) {
      return '6/8';
    }
    return '4/4';
  }

  function expandBeatsForSixEight(beatFrames, tempoVal) {
    if (tempoVal >= 120.0 || beatFrames.length < 2) {
      return beatFrames;
    }
    const expanded = [];
    for (let i = 0; i < beatFrames.length - 1; i++) {
      const f0 = beatFrames[i];
      const f1 = beatFrames[i + 1];
      expanded.push(f0);
      if (f1 - f0 >= 3) {
        expanded.push(Math.round(f0 + (f1 - f0) / 3.0));
        expanded.push(Math.round(f0 + (2.0 * (f1 - f0)) / 3.0));
      }
    }
    expanded.push(beatFrames[beatFrames.length - 1]);
    return Array.from(new Set(expanded)).sort(function (a, b) { return a - b; });
  }

  function detectDownbeatAndPickup(accents, harmChanges, beatRms, beatsPerBar) {
    const nBeats = accents.length;
    if (nBeats < beatsPerBar * 2) {
      return { firstBarBeatIdx: 0, hasPickup: false };
    }

    const activeVals = [];
    for (let i = 0; i < nBeats; i++) {
      if (beatRms[i] > 0) activeVals.push(beatRms[i]);
    }
    if (activeVals.length === 0) {
      return { firstBarBeatIdx: 0, hasPickup: false };
    }

    const medianRms = medianOfArray(activeVals);
    const silenceThresh = medianRms * 0.12;

    let firstActive = 0;
    for (let i = 0; i < nBeats; i++) {
      if (beatRms[i] >= silenceThresh) {
        firstActive = i;
        break;
      }
    }

    const phaseScores = new Float64Array(beatsPerBar);
    for (let p = 0; p < beatsPerBar; p++) {
      let sum = 0.0;
      let cnt = 0;
      for (let idx = p; idx < nBeats; idx += beatsPerBar) {
        if (idx >= firstActive) {
          sum += 0.45 * accents[idx] + 0.55 * harmChanges[idx];
          cnt++;
        }
      }
      phaseScores[p] = cnt > 0 ? sum / cnt : 0.0;
    }

    let bestPhase = 0;
    for (let p = 1; p < beatsPerBar; p++) {
      if (phaseScores[p] > phaseScores[bestPhase]) bestPhase = p;
    }
    const firstActivePhase = firstActive % beatsPerBar;

    if (bestPhase === firstActivePhase) {
      return { firstBarBeatIdx: firstActive, hasPickup: false };
    }

    const pickupBeats = (bestPhase - firstActivePhase + beatsPerBar) % beatsPerBar;
    const firstDownbeat = firstActive + pickupBeats;

    let pickupEnergy = 0.0;
    if (firstDownbeat > firstActive) {
      let pSum = 0.0;
      for (let i = firstActive; i < firstDownbeat; i++) pSum += beatRms[i];
      pickupEnergy = pSum / (firstDownbeat - firstActive);
    }
    const confRatio = phaseScores[bestPhase] / (phaseScores[firstActivePhase] + 1e-8);

    if (pickupBeats >= 1 && pickupBeats < beatsPerBar && pickupEnergy >= medianRms * 0.22 && confRatio >= 1.15) {
      return { firstBarBeatIdx: firstDownbeat, hasPickup: true };
    }
    return { firstBarBeatIdx: firstActive, hasPickup: false };
  }

  function computeLocalKeyBonuses(beatChromas, globalRoot, globalMode, windowBeats) {
    const nBeats = beatChromas.length;
    if (nBeats === 0) return [];
    const win = windowBeats || 24;

    const globalMean = new Float64Array(12);
    for (let t = 0; t < nBeats; t++) {
      const c = beatChromas[t];
      for (let pc = 0; pc < 12; pc++) globalMean[pc] += c[pc];
    }
    for (let pc = 0; pc < 12; pc++) globalMean[pc] /= nBeats;
    const globalUnit = normalizeL2(globalMean);

    // O(N) 누적합
    const csum = new Array(12);
    for (let pc = 0; pc < 12; pc++) {
      const arr = new Float64Array(nBeats + 1);
      for (let t = 0; t < nBeats; t++) {
        arr[t + 1] = arr[t] + beatChromas[t][pc];
      }
      csum[pc] = arr;
    }

    const rawKeys = new Array(nBeats);
    const loc = new Float64Array(12);
    const blended = new Float64Array(12);

    for (let t = 0; t < nBeats; t++) {
      const s = Math.max(0, t - win);
      const e = Math.min(nBeats, t + win + 1);
      for (let pc = 0; pc < 12; pc++) {
        loc[pc] = csum[pc][e] - csum[pc][s];
      }
      const lNorm = l2Norm(loc);
      if (lNorm < 1e-6) {
        rawKeys[t] = globalRoot + ':' + globalMode;
        continue;
      }
      for (let pc = 0; pc < 12; pc++) {
        blended[pc] = 0.84 * (loc[pc] / lNorm) + 0.16 * globalUnit[pc];
      }
      const k = detectKey(blended);
      rawKeys[t] = k.root + ':' + k.mode;
    }

    // ±4비트 다수결 스무딩
    const bonuses = new Array(nBeats);
    const smoothR = 4;
    for (let t = 0; t < nBeats; t++) {
      const s = Math.max(0, t - smoothR);
      const e = Math.min(nBeats, t + smoothR + 1);
      const counts = Object.create(null);
      let bestKey = rawKeys[t];
      let bestCnt = -1;
      for (let i = s; i < e; i++) {
        const keyStr = rawKeys[i];
        const nextCnt = (counts[keyStr] || 0) + 1;
        counts[keyStr] = nextCnt;
        if (nextCnt > bestCnt) {
          bestCnt = nextCnt;
          bestKey = keyStr;
        }
      }
      const parts = bestKey.split(':');
      bonuses[t] = getDiatonicChordBonuses(parseInt(parts[0], 10), parts[1]);
    }
    return bonuses;
  }

  function decodeChordsViterbi(
    beatChromas,
    beatBassChromas,
    activeMask,
    localDiatonicBonuses,
    firstBarBeatIdx,
    beatsPerBar
  ) {
    const nBeats = beatChromas.length;
    if (nBeats === 0) return [];

    const silenceIdx = N_CHORDS;
    const nStates = N_CHORDS + 1;
    const emissions = new Float64Array(nBeats * nStates);
    emissions.fill(-1.0);

    const sus4Indices = [];
    for (let i = 0; i < N_CHORDS; i++) {
      if (CHORD_IS_SUS4[i]) sus4Indices.push(i);
    }

    const cNorm = new Float64Array(12);
    const bNorm = new Float64Array(12);
    const scores = new Float64Array(N_CHORDS);

    for (let t = 0; t < nBeats; t++) {
      const rowOff = t * nStates;
      if (!activeMask[t]) {
        emissions[rowOff + silenceIdx] = 1.2;
        continue;
      }

      const cVec = beatChromas[t];
      const cNormVal = l2Norm(cVec);
      if (cNormVal < 1e-4) {
        emissions[rowOff + silenceIdx] = 1.2;
        continue;
      }
      for (let pc = 0; pc < 12; pc++) cNorm[pc] = cVec[pc] / cNormVal;

      for (let c = 0; c < N_CHORDS; c++) {
        const tpl = CHORD_TEMPLATE_VECS[c];
        let dot = 0.0;
        for (let pc = 0; pc < 12; pc++) dot += cNorm[pc] * tpl[pc];
        scores[c] = dot * CHORD_BIASES[c];
      }

      // 1) 저음(베이스/기타 6·5번 줄) 근음 및 전위 가중치
      const bVec = beatBassChromas[t];
      const bNormVal = l2Norm(bVec);
      if (bNormVal > 1e-4) {
        let bSum = 0.0;
        let bMax = 0.0;
        let topBassPc = 0;
        for (let pc = 0; pc < 12; pc++) {
          const val = bVec[pc] / bNormVal;
          bNorm[pc] = val;
          bSum += val;
          if (val > bMax) {
            bMax = val;
            topBassPc = pc;
          }
        }
        const bMean = bSum / 12.0;
        const bassConf = Math.max(0.0, Math.min(1.0, (bMax - bMean) / 0.42));
        if (bassConf > 0.05) {
          const rootW = 0.17 * bassConf;
          const invW = 0.055 * bassConf;
          const topW = 0.04 * bassConf;
          for (let c = 0; c < N_CHORDS; c++) {
            const r = CHORD_ROOTS[c];
            const invBass = Math.max(bNorm[CHORD_THIRDS[c]], bNorm[CHORD_FIFTHS[c]]);
            scores[c] += rootW * bNorm[r] + invW * invBass;
            if (r === topBassPc) scores[c] += topW;
          }
        }
      }

      // 2) sus4 오탐 억제
      for (let si = 0; si < sus4Indices.length; si++) {
        const sIdx = sus4Indices[si];
        const r = CHORD_ROOTS[sIdx];
        const p4Val = cNorm[(r + 5) % 12];
        const thirdVal = Math.max(cNorm[(r + 4) % 12], cNorm[(r + 3) % 12]);
        if (thirdVal > 0.55 * p4Val) {
          const ratio = Math.min(1.25, thirdVal / (p4Val + 1e-6));
          scores[sIdx] -= 0.14 * ratio;
        }
      }

      // 3) 7화음 7음 실재성 검증
      for (let c = 0; c < N_CHORDS; c++) {
        const sevPc = CHORD_SEVENTH_PC[c];
        if (sevPc >= 0) {
          const r = CHORD_ROOTS[c];
          if (cNorm[sevPc] < 0.30 * Math.max(cNorm[r], 1e-6)) {
            scores[c] -= 0.06;
          }
        }
      }

      // 4) 로컬 조성 다이아토닉·기능 화성 보너스
      const locBonus = localDiatonicBonuses[t];
      for (let c = 0; c < N_CHORDS; c++) {
        emissions[rowOff + c] = scores[c] + locBonus[c];
      }
      emissions[rowOff + silenceIdx] = -0.35;
    }

    // Viterbi DP
    const dpPrev = new Float64Array(nStates);
    const dpCurr = new Float64Array(nStates);
    const back = new Int32Array(nBeats * nStates);
    for (let s = 0; s < nStates; s++) dpPrev[s] = emissions[s];

    for (let t = 1; t < nBeats; t++) {
      const posInBar = t >= firstBarBeatIdx ? ((t - firstBarBeatIdx) % beatsPerBar) : 0;
      let changePen;
      let sus4HoldPen;
      if (posInBar === 0) {
        changePen = 0.080;
        sus4HoldPen = 0.025;
      } else if ((beatsPerBar === 4 && posInBar === 2) || (beatsPerBar === 6 && posInBar === 3)) {
        changePen = 0.100;
        sus4HoldPen = 0.010;
      } else {
        changePen = 0.215;
        sus4HoldPen = 0.005;
      }

      const emitOff = t * nStates;
      const backOff = t * nStates;

      // 목표 상태 j (0..N_CHORDS-1: 코드)
      for (let j = 0; j < N_CHORDS; j++) {
        let bestPrev = 0;
        let bestVal = -1e18;
        for (let i = 0; i < N_CHORDS; i++) {
          let trans;
          if (i === j) {
            trans = CHORD_IS_SUS4[j] ? -sus4HoldPen : 0.0;
          } else {
            trans = -changePen + HARMONIC_TRANS_BONUS[i * N_CHORDS + j];
          }
          const cand = dpPrev[i] + trans;
          if (cand > bestVal) {
            bestVal = cand;
            bestPrev = i;
          }
        }
        // 무음 -> 코드 전이
        const fromSil = dpPrev[silenceIdx] - 0.05;
        if (fromSil > bestVal) {
          bestVal = fromSil;
          bestPrev = silenceIdx;
        }
        dpCurr[j] = bestVal + emissions[emitOff + j];
        back[backOff + j] = bestPrev;
      }

      // 목표 상태 silenceIdx
      let bestSilPrev = silenceIdx;
      let bestSilVal = dpPrev[silenceIdx];
      for (let i = 0; i < N_CHORDS; i++) {
        const cand = dpPrev[i] - 0.05;
        if (cand > bestSilVal) {
          bestSilVal = cand;
          bestSilPrev = i;
        }
      }
      dpCurr[silenceIdx] = bestSilVal + emissions[emitOff + silenceIdx];
      back[backOff + silenceIdx] = bestSilPrev;

      dpPrev.set(dpCurr);
    }

    const path = new Int32Array(nBeats);
    let lastState = 0;
    let lastBest = dpPrev[0];
    for (let s = 1; s < nStates; s++) {
      if (dpPrev[s] > lastBest) {
        lastBest = dpPrev[s];
        lastState = s;
      }
    }
    path[nBeats - 1] = lastState;
    for (let t = nBeats - 2; t >= 0; t--) {
      path[t] = back[(t + 1) * nStates + path[t + 1]];
    }

    const decoded = new Array(nBeats);
    for (let t = 0; t < nBeats; t++) {
      decoded[t] = path[t] === silenceIdx ? null : CHORD_IDS[path[t]];
    }
    return decoded;
  }

  function chordEquals(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a[0] === b[0] && a[1] === b[1];
  }

  function groupBarBeatChords(barBeatChords) {
    const nBeats = barBeatChords.length;
    if (nBeats === 0) return [[1, 1, null]];
    const runs = [];
    let start = 0;
    for (let i = 1; i <= nBeats; i++) {
      if (i === nBeats || !chordEquals(barBeatChords[i], barBeatChords[start])) {
        runs.push([start + 1, i, barBeatChords[start]]);
        start = i;
      }
    }
    return runs;
  }

  function formatBarLines(barNum, segments, useFlats) {
    const barLines = [barNum + '마디'];
    if (segments.length === 1) {
      barLines.push(chordToKorean(segments[0][2], useFlats));
      return barLines;
    }
    for (let i = 0; i < segments.length; i++) {
      const startB = segments[i][0];
      const endB = segments[i][1];
      const cid = segments[i][2];
      const kor = chordToKorean(cid, useFlats);
      const parts = [];
      for (let b = startB; b <= endB; b++) parts.push(b + '박');
      barLines.push(parts.join(' ') + ' ' + kor);
    }
    return barLines;
  }

  function indexToPartLabel(idx) {
    const chars = [];
    let n = idx + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      n = Math.floor((n - 1) / 26);
      chars.push(String.fromCharCode(65 + rem));
    }
    chars.reverse();
    return chars.join('');
  }

  // 마디별 48차원 화성 벡터, 12차원 전조 불변 크로마, 무음 여부 구축
  function buildBarHarmonicFeatures(barBeatChromasList, barSegmentsList) {
    const nBars = barBeatChromasList.length;
    const feats = new Array(nBars);
    const chroma12 = new Array(nBars);
    const isSilent = new Uint8Array(nBars);

    function medianCols(vecs, start, end) {
      const cnt = end - start;
      const out = new Float64Array(12);
      if (cnt <= 0) return out;
      const tmp = new Float64Array(cnt);
      for (let pc = 0; pc < 12; pc++) {
        for (let j = 0; j < cnt; j++) tmp[j] = vecs[start + j][pc];
        tmp.sort();
        const mid = cnt >> 1;
        out[pc] = (cnt & 1) ? tmp[mid] : 0.5 * (tmp[mid - 1] + tmp[mid]);
      }
      return out;
    }

    for (let i = 0; i < nBars; i++) {
      const bChromas = barBeatChromasList[i];
      const segs = barSegmentsList[i];

      const allNone = segs.every(function (seg) { return seg[2] === null; });
      if (!bChromas || bChromas.length === 0 || allNone) {
        isSilent[i] = 1;
        feats[i] = new Float64Array(48);
        chroma12[i] = new Float64Array(12);
        continue;
      }

      const nB = bChromas.length;
      const mid = Math.max(1, nB >> 1);
      const cFull = normalizeL2(medianCols(bChromas, 0, nB));
      const cH1 = normalizeL2(medianCols(bChromas, 0, mid));
      const cH2 = nB > 1 ? normalizeL2(medianCols(bChromas, mid, nB)) : new Float64Array(cH1);

      const tplAcc = new Float64Array(12);
      for (let s = 0; s < segs.length; s++) {
        const cid = segs[s][2];
        if (cid) {
          const tpl = CHORD_TEMPLATE_MAP[cid[0] + ':' + cid[1]];
          if (tpl) {
            const w = Math.max(1, segs[s][1] - segs[s][0] + 1);
            for (let pc = 0; pc < 12; pc++) tplAcc[pc] += tpl[pc] * w;
          }
        }
      }
      const cTpl = normalizeL2(tplAcc);

      const c12 = new Float64Array(12);
      for (let pc = 0; pc < 12; pc++) {
        c12[pc] = 0.55 * cFull[pc] + 0.45 * cTpl[pc];
      }
      chroma12[i] = normalizeL2(c12);

      const combined = new Float64Array(48);
      for (let pc = 0; pc < 12; pc++) {
        combined[pc] = 0.55 * cFull[pc];
        combined[12 + pc] = 0.45 * cTpl[pc];
        combined[24 + pc] = 0.35 * cH1[pc];
        combined[36 + pc] = 0.35 * cH2[pc];
      }
      feats[i] = normalizeL2(combined);
    }

    return { feats: feats, chroma12: chroma12, isSilent: isSilent };
  }

  function dotVec(a, b) {
    let s = 0.0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  function computeBarSsm(feats, isSilent) {
    const n = feats.length;
    const S = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      S[i * n + i] = 1.0;
      for (let j = i + 1; j < n; j++) {
        let sim;
        if (isSilent[i] && isSilent[j]) {
          sim = 1.0;
        } else if (isSilent[i] || isSilent[j]) {
          sim = 0.0;
        } else {
          sim = Math.max(0.0, Math.min(1.0, dotVec(feats[i], feats[j])));
        }
        S[i * n + j] = sim;
        S[j * n + i] = sim;
      }
    }
    return S;
  }

  function dtwSimMatrix(simMat, L1, L2, band) {
    if (L1 === 0 || L2 === 0) return 0.0;
    if (L1 === L2 && band === 0) {
      let s = 0.0;
      for (let i = 0; i < L1; i++) s += simMat[i * L2 + i];
      return s / L1;
    }

    const effBand = Math.max(band, Math.abs(L1 - L2));
    const negInf = -1e9;
    const dp = new Float64Array(L1 * L2);
    const steps = new Float64Array(L1 * L2);
    dp.fill(negInf);
    steps.fill(1.0);
    dp[0] = simMat[0];

    for (let i = 0; i < L1; i++) {
      const center = Math.round((i * L2) / L1);
      const jMin = Math.max(0, center - effBand);
      const jMax = Math.min(L2 - 1, center + effBand);
      for (let j = jMin; j <= jMax; j++) {
        if (i === 0 && j === 0) continue;
        let bestAvg = negInf;
        let bestSum = negInf;
        let bestCnt = 1.0;
        const val = simMat[i * L2 + j];
        const preds = [[i - 1, j - 1], [i - 1, j], [i, j - 1]];
        for (let p = 0; p < 3; p++) {
          const pi = preds[p][0];
          const pj = preds[p][1];
          if (pi >= 0 && pj >= 0) {
            const prevDp = dp[pi * L2 + pj];
            if (prevDp > negInf * 0.5) {
              const candSum = prevDp + val;
              const candCnt = steps[pi * L2 + pj] + 1.0;
              const candAvg = candSum / candCnt;
              if (candAvg > bestAvg) {
                bestAvg = candAvg;
                bestSum = candSum;
                bestCnt = candCnt;
              }
            }
          }
        }
        if (bestSum > negInf * 0.5) {
          dp[i * L2 + j] = bestSum;
          steps[i * L2 + j] = bestCnt;
        }
      }
    }

    const endDp = dp[(L1 - 1) * L2 + (L2 - 1)];
    if (endDp <= negInf * 0.5) return 0.0;
    return endDp / steps[(L1 - 1) * L2 + (L2 - 1)];
  }

  function dtwSequenceSimilarity(A, B, band) {
    const L1 = A.length;
    const L2 = B.length;
    if (L1 === 0 || L2 === 0) return 0.0;
    const sim = new Float64Array(L1 * L2);
    for (let i = 0; i < L1; i++) {
      for (let j = 0; j < L2; j++) {
        sim[i * L2 + j] = Math.max(0.0, Math.min(1.0, dotVec(A[i], B[j])));
      }
    }
    return dtwSimMatrix(sim, L1, L2, band);
  }

  function segmentPairSimilarity(seg1, seg2, feats, chroma12, isSilent, S, S_norm, N) {
    const s1 = seg1[0], e1 = seg1[1];
    const s2 = seg2[0], e2 = seg2[1];
    const L1 = e1 - s1;
    const L2 = e2 - s2;
    if (L1 <= 0 || L2 <= 0) return { raw: 0.0, norm: 0.0 };

    let silCnt1 = 0, silCnt2 = 0;
    for (let i = s1; i < e1; i++) silCnt1 += isSilent[i];
    for (let i = s2; i < e2; i++) silCnt2 += isSilent[i];
    const sil1 = silCnt1 / L1;
    const sil2 = silCnt2 / L2;
    if (sil1 > 0.8 && sil2 > 0.8) return { raw: 1.0, norm: 1.0 };
    if ((sil1 > 0.8) !== (sil2 > 0.8)) return { raw: 0.0, norm: 0.0 };

    const lenRatio = Math.min(L1, L2) / Math.max(L1, L2);
    if (lenRatio < 0.62) return { raw: 0.0, norm: 0.0 };

    let rawSim;
    let normSim;
    if (L1 === L2) {
      let sumRaw = 0.0;
      let sumNorm = 0.0;
      for (let k = 0; k < L1; k++) {
        sumRaw += S[(s1 + k) * N + (s2 + k)];
        sumNorm += S_norm[(s1 + k) * N + (s2 + k)];
      }
      const directRaw = sumRaw / L1;
      const directNorm = sumNorm / L1;
      const dtwRaw = dtwSequenceSimilarity(feats.slice(s1, e1), feats.slice(s2, e2), 1);
      rawSim = Math.max(directRaw, dtwRaw - 0.03);
      normSim = directNorm;
    } else {
      const band = Math.max(1, Math.abs(L1 - L2));
      const lenPen = Math.pow(lenRatio, 0.45);
      const subRaw = new Float64Array(L1 * L2);
      const subNorm = new Float64Array(L1 * L2);
      for (let i = 0; i < L1; i++) {
        for (let j = 0; j < L2; j++) {
          subRaw[i * L2 + j] = S[(s1 + i) * N + (s2 + j)];
          subNorm[i * L2 + j] = S_norm[(s1 + i) * N + (s2 + j)];
        }
      }
      rawSim = dtwSimMatrix(subRaw, L1, L2, band) * lenPen;
      normSim = dtwSimMatrix(subNorm, L1, L2, band) * lenPen;
    }

    // 전조(키 변경) 후렴 대응
    if (L1 >= 4 && L2 >= 4) {
      let bestTrans = 0.0;
      const shiftedB = new Array(L2);
      for (let shift = 1; shift < 12; shift++) {
        for (let j = 0; j < L2; j++) {
          const src = chroma12[s2 + j];
          const v = new Float64Array(12);
          for (let pc = 0; pc < 12; pc++) v[(pc + shift) % 12] = src[pc];
          shiftedB[j] = v;
        }
        let ts;
        if (L1 === L2) {
          let sum = 0.0;
          for (let k = 0; k < L1; k++) sum += dotVec(chroma12[s1 + k], shiftedB[k]);
          ts = sum / L1;
        } else {
          ts = dtwSequenceSimilarity(chroma12.slice(s1, e1), shiftedB, Math.max(1, Math.abs(L1 - L2))) *
            Math.pow(lenRatio, 0.45);
        }
        if (ts > bestTrans) bestTrans = ts;
      }
      if (bestTrans >= 0.87) {
        const transRaw = bestTrans - 0.04;
        if (transRaw > rawSim) {
          rawSim = transRaw;
          normSim = Math.max(normSim, (bestTrans - 0.55) / 0.45);
        }
      }
    }

    return {
      raw: Math.max(0.0, Math.min(1.0, rawSim)),
      norm: Math.max(0.0, Math.min(1.0, normSim)),
    };
  }

  function computePathEnhancedRecurrence(S_norm, chroma12, N, minLag, diagK) {
    const P = new Float64Array(N * N);

    // 1) 절대 화성 대각선 강화
    for (let lag = minLag; lag <= N - diagK; lag++) {
      const L = N - lag;
      if (L < diagK) continue;
      const d = new Float64Array(L);
      const csum = new Float64Array(L + 1);
      for (let i = 0; i < L; i++) {
        d[i] = S_norm[i * N + (i + lag)];
        csum[i + 1] = csum[i] + d[i];
      }
      const bestWin = new Float64Array(L);
      for (let wIdx = 0; wIdx <= L - diagK; wIdx++) {
        const avg = (csum[wIdx + diagK] - csum[wIdx]) / diagK;
        if (avg >= 0.40) {
          for (let k = 0; k < diagK; k++) {
            if (avg > bestWin[wIdx + k]) bestWin[wIdx + k] = avg;
          }
        }
      }
      for (let i = 0; i < L; i++) {
        if (bestWin[i] >= 0.40 && d[i] >= 0.12) {
          const val = 0.72 * bestWin[i] + 0.28 * Math.max(0.0, Math.min(1.0, d[i]));
          if (val > P[i * N + (i + lag)]) {
            P[i * N + (i + lag)] = val;
            P[(i + lag) * N + i] = val;
          }
        }
      }
    }

    // 2) 전조된 반복 대각선 보조 감지
    if (N >= 16) {
      const shifted = new Array(N);
      for (let shift = 1; shift < 12; shift++) {
        for (let i = 0; i < N; i++) {
          const src = chroma12[i];
          const v = new Float64Array(12);
          for (let pc = 0; pc < 12; pc++) v[(pc + shift) % 12] = src[pc];
          shifted[i] = v;
        }
        for (let lag = minLag; lag <= N - diagK; lag++) {
          const L = N - lag;
          if (L < diagK) continue;
          const d = new Float64Array(L);
          const csum = new Float64Array(L + 1);
          for (let i = 0; i < L; i++) {
            d[i] = Math.max(0.0, Math.min(1.0, dotVec(chroma12[i], shifted[i + lag])));
            csum[i + 1] = csum[i] + d[i];
          }
          let maxAvg = 0.0;
          const bestWin = new Float64Array(L);
          for (let wIdx = 0; wIdx <= L - diagK; wIdx++) {
            const avg = (csum[wIdx + diagK] - csum[wIdx]) / diagK;
            if (avg > maxAvg) maxAvg = avg;
            if (avg >= 0.88) {
              for (let k = 0; k < diagK; k++) {
                if (avg > bestWin[wIdx + k]) bestWin[wIdx + k] = avg;
              }
            }
          }
          if (maxAvg < 0.88) continue;
          for (let i = 0; i < L; i++) {
            if (d[i] >= 0.72) {
              const val = Math.max(0.0, Math.min(1.0, (bestWin[i] - 0.60) / 0.40)) * 0.90;
              if (val > P[i * N + (i + lag)]) {
                P[i * N + (i + lag)] = val;
                P[(i + lag) * N + i] = val;
              }
            }
          }
        }
      }
    }

    let R = new Float64Array(N * N);
    for (let i = 0; i < N * N; i++) {
      R[i] = Math.max(0.0, Math.min(1.0, (P[i] - 0.30) / 0.70));
    }

    if (N >= 24) {
      const Rw = new Float64Array(N * N);
      for (let lag = minLag; lag <= N - minLag; lag++) {
        const L = N - lag;
        const d = new Float64Array(L);
        const active = new Uint8Array(L);
        for (let i = 0; i < L; i++) {
          d[i] = R[i * N + (i + lag)];
          active[i] = d[i] >= 0.25 ? 1 : 0;
        }
        for (let k = 1; k < L - 1; k++) {
          if (!active[k] && active[k - 1] && active[k + 1] && d[k] >= 0.08) {
            active[k] = 1;
          }
        }
        let idx = 0;
        while (idx < L) {
          if (!active[idx]) {
            idx++;
            continue;
          }
          let end = idx;
          while (end < L && active[end]) end++;
          const runLen = end - idx;
          if (runLen >= diagK) {
            const lenW = Math.min(1.0, Math.pow(runLen / 6.0, 1.5));
            for (let i = idx; i < end; i++) {
              const baseVal = (i > idx && i < end - 1) ? Math.max(d[i], 0.30) : d[i];
              const val = baseVal * lenW;
              if (val > Rw[i * N + (i + lag)]) {
                Rw[i * N + (i + lag)] = val;
                Rw[(i + lag) * N + i] = val;
              }
            }
          }
          idx = end;
        }
      }
      R = Rw;
    }

    return R;
  }

  // Average Linkage 계층적 군집화 (scipy linkage(method='average') + fcluster(t, 'distance') 1:1 동등)
  function averageLinkageClusters(distMat, M, threshold) {
    const clusters = [];
    for (let i = 0; i < M; i++) {
      clusters.push({ members: [i], active: true });
    }
    // 클러스터 간 거리 행렬 (동적 갱신)
    const dMat = new Float64Array(distMat);

    while (true) {
      let bestA = -1;
      let bestB = -1;
      let minDist = Infinity;

      for (let i = 0; i < M; i++) {
        if (!clusters[i].active) continue;
        for (let j = i + 1; j < M; j++) {
          if (!clusters[j].active) continue;
          const d = dMat[i * M + j];
          if (d < minDist) {
            minDist = d;
            bestA = i;
            bestB = j;
          }
        }
      }

      if (bestA < 0 || minDist > threshold) {
        break;
      }

      const sizeA = clusters[bestA].members.length;
      const sizeB = clusters[bestB].members.length;
      const totalSize = sizeA + sizeB;

      // UPGMA 평균 거리 갱신
      for (let k = 0; k < M; k++) {
        if (!clusters[k].active || k === bestA || k === bestB) continue;
        const newDist = (sizeA * dMat[bestA * M + k] + sizeB * dMat[bestB * M + k]) / totalSize;
        dMat[bestA * M + k] = newDist;
        dMat[k * M + bestA] = newDist;
      }

      clusters[bestA].members = clusters[bestA].members.concat(clusters[bestB].members);
      clusters[bestB].active = false;
    }

    const clusterIds = new Int32Array(M);
    let nextCid = 1;
    for (let i = 0; i < M; i++) {
      if (!clusters[i].active) continue;
      for (let j = 0; j < clusters[i].members.length; j++) {
        clusterIds[clusters[i].members[j]] = nextCid;
      }
      nextCid++;
    }
    return clusterIds;
  }

  function segmentProgressionForm(barBeatChromasList, barSegmentsList) {
    const N = barBeatChromasList.length;
    if (N === 0) return [];
    if (N <= 6) return [['A', 0, N]];

    const bh = buildBarHarmonicFeatures(barBeatChromasList, barSegmentsList);
    const feats = bh.feats;
    const chroma12 = bh.chroma12;
    const isSilent = bh.isSilent;
    const S = computeBarSsm(feats, isSilent);

    // 배경 분포 기준 정규화
    const offVals = [];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        if (Math.abs(i - j) >= 3) offVals.push(S[i * N + j]);
      }
    }
    let bgMed = 0.55;
    let bgHi = 0.95;
    if (offVals.length > 0) {
      bgMed = medianOfArray(offVals);
      bgHi = percentileOfArray(offVals, 93);
      if (bgMed > 0.85) {
        bgMed = 0.55;
        bgHi = 0.95;
      }
    }
    const scale = Math.max(0.16, bgHi - bgMed);
    const S_norm = new Float64Array(N * N);
    for (let i = 0; i < N * N; i++) {
      S_norm[i] = Math.max(0.0, Math.min(1.0, (S[i] - bgMed) / scale));
    }
    for (let i = 0; i < N; i++) S_norm[i * N + i] = 1.0;

    const minLag = N >= 12 ? 4 : 3;
    const diagK = N >= 16 ? 4 : 3;
    const R = computePathEnhancedRecurrence(S_norm, chroma12, N, minLag, diagK);

    // 시간-지연 구조 특징 행렬 L_mat (N x (2N + 1))
    const LDim = 2 * N + 1;
    const LMat = new Array(N);
    for (let i = 0; i < N; i++) {
      const row = new Float64Array(LDim);
      let maxR = 0.0;
      for (let j = 0; j < N; j++) {
        const lag = j - i;
        if (Math.abs(lag) >= minLag) {
          const rv = R[i * N + j];
          row[lag + N] = rv;
          if (rv > maxR) maxR = rv;
        }
      }
      row[2 * N] = 0.85 * Math.max(0.0, 1.0 - maxR);
      const norm = l2Norm(row);
      if (norm > 1e-8) {
        const inv = 1.0 / norm;
        for (let k = 0; k < LDim; k++) row[k] *= inv;
      }
      LMat[i] = row;
    }

    // 1) Time-Lag 구조 노벨티
    const lagNov = new Float64Array(N);
    const vl = new Float64Array(LDim);
    const vr = new Float64Array(LDim);

    function blockJump(t, w) {
      const a0 = Math.max(0, t - w);
      const b1 = Math.min(N, t + w);
      const cntL = t - a0;
      const cntR = b1 - t;
      if (cntL <= 0 || cntR <= 0) return 0.0;
      vl.fill(0.0);
      vr.fill(0.0);
      for (let i = a0; i < t; i++) {
        const row = LMat[i];
        for (let k = 0; k < LDim; k++) vl[k] += row[k];
      }
      for (let i = t; i < b1; i++) {
        const row = LMat[i];
        for (let k = 0; k < LDim; k++) vr[k] += row[k];
      }
      const nl = l2Norm(vl);
      const nr = l2Norm(vr);
      if (nl < 1e-8 || nr < 1e-8) return 0.0;
      return Math.max(0.0, 1.0 - dotVec(vl, vr) / (nl * nr));
    }

    for (let t = 1; t < N; t++) {
      const step1 = Math.max(0.0, 1.0 - dotVec(LMat[t - 1], LMat[t]));
      lagNov[t] = 0.45 * step1 + 0.30 * blockJump(t, 2) + 0.25 * blockJump(t, 4);
    }

    // 2) 대각선 반복 시작/끝 경계 투표
    const diagVote = new Float64Array(N);
    for (let lag = minLag; lag <= N - minLag; lag++) {
      const L = N - lag;
      const d = new Float64Array(L);
      const active = new Uint8Array(L);
      for (let i = 0; i < L; i++) {
        d[i] = R[i * N + (i + lag)];
        active[i] = d[i] >= 0.40 ? 1 : 0;
      }
      for (let k = 1; k < L - 1; k++) {
        if (!active[k] && active[k - 1] && active[k + 1] && d[k] >= 0.15) {
          active[k] = 1;
        }
      }
      let idx = 0;
      while (idx < L) {
        if (!active[idx]) {
          idx++;
          continue;
        }
        let end = idx;
        while (end < L && active[end]) end++;
        const runLen = end - idx;
        if (runLen >= diagK) {
          let sumD = 0.0;
          for (let i = idx; i < end; i++) sumD += d[i];
          const strength = sumD / runLen;
          const wVote = strength * (runLen >= 6 ? 1.15 : 0.75);
          const bounds = [idx, end, idx + lag, end + lag];
          for (let b = 0; b < 4; b++) {
            const pos = bounds[b];
            if (pos > 0 && pos < N) diagVote[pos] += wVote;
          }
          if (runLen >= lag) {
            let pos = idx + lag;
            while (pos < end + lag) {
              if (pos > 0 && pos < N) diagVote[pos] += wVote * 0.90;
              pos += lag;
            }
          }
        }
        idx = end;
      }
    }

    const diagScore = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      diagScore[i] = 1.0 - Math.exp(-diagVote[i] / 2.0);
    }

    // 3) 직접 화성 변화 노벨티
    const harmNov = new Float64Array(N);
    const hl = new Float64Array(12);
    const hr = new Float64Array(12);
    for (let t = 1; t < N; t++) {
      const w = Math.min(4, t, N - t);
      hl.fill(0.0);
      hr.fill(0.0);
      for (let i = t - w; i < t; i++) {
        for (let pc = 0; pc < 12; pc++) hl[pc] += chroma12[i][pc];
      }
      for (let i = t; i < t + w; i++) {
        for (let pc = 0; pc < 12; pc++) hr[pc] += chroma12[i][pc];
      }
      const nl = l2Norm(hl);
      const nr = l2Norm(hr);
      if (nl > 1e-8 && nr > 1e-8) {
        harmNov[t] = Math.max(0.0, 1.0 - dotVec(hl, hr) / (nl * nr));
      }
    }

    const BScore = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      BScore[i] = 0.55 * lagNov[i] + 0.33 * diagScore[i] + 0.12 * harmNov[i];
    }

    // 4) DP 기반 전역 최적 가변 길이 구간 분할
    const maxSegLen = Math.min(16, N);
    const minMidLen = N >= 16 ? 4 : 3;
    const meanBuf = new Float64Array(LDim);

    function segCoherence(s, e) {
      const cnt = e - s;
      meanBuf.fill(0.0);
      for (let i = s; i < e; i++) {
        const row = LMat[i];
        for (let k = 0; k < LDim; k++) meanBuf[k] += row[k];
      }
      const nm = l2Norm(meanBuf);
      if (nm < 1e-8) return 0.5;
      const inv = 1.0 / nm;
      let sum = 0.0;
      for (let i = s; i < e; i++) {
        sum += dotVec(LMat[i], meanBuf) * inv;
      }
      return sum / cnt;
    }

    function lengthPrior(segLen, isEdge) {
      if (N >= 24) {
        if (segLen === 8) return 0.35;
        if (segLen === 6 || segLen === 7 || segLen === 9 || segLen === 10) return 0.12;
        if (segLen === 4) return 0.08;
        if (segLen === 12) return 0.10;
        if (segLen === 5) return 0.05;
        if (segLen === 3) return isEdge ? -0.25 : -0.60;
        if (segLen === 2) return isEdge ? -0.45 : -1.20;
        return 0.0;
      }
      if (segLen === 4 || segLen === 8) return 0.20;
      if (segLen === 3) return isEdge ? -0.15 : -0.35;
      if (segLen === 2) return isEdge ? -0.35 : -0.90;
      return 0.0;
    }

    const negInf = -1e12;
    const dp = new Float64Array(N + 1);
    const parent = new Int32Array(N + 1);
    dp.fill(negInf);
    parent.fill(-1);
    dp[0] = 0.0;

    const boundaryWeight = 2.40;
    const segmentPenalty = N >= 24 ? 1.75 : 1.50;

    for (let e = 2; e <= N; e++) {
      const sMin = Math.max(0, e - maxSegLen);
      for (let s = sMin; s < e - 1; s++) {
        if (dp[s] <= negInf * 0.5) continue;
        const segLen = e - s;
        const isEdge = (s === 0 || e === N);
        if (!isEdge && segLen < minMidLen) continue;
        if (isEdge && segLen < (N >= 24 ? 3 : 2)) continue;

        const coh = segCoherence(s, e);
        let score = dp[s] + coh * segLen - segmentPenalty + lengthPrior(segLen, isEdge);
        if (e < N) score += boundaryWeight * BScore[e];
        if (score > dp[e]) {
          dp[e] = score;
          parent[e] = s;
        }
      }
    }

    const rawSegs = [];
    let cur = N;
    while (cur > 0) {
      const prev = parent[cur];
      if (prev < 0) {
        rawSegs.push([0, cur]);
        break;
      }
      rawSegs.push([prev, cur]);
      cur = prev;
    }
    rawSegs.reverse();

    // 5) 12~16마디 연속 동일 반복(A A) 후처리 분할
    const refinedSegs = [];
    for (let i = 0; i < rawSegs.length; i++) {
      const s = rawSegs[i][0];
      const e = rawSegs[i][1];
      const segLen = e - s;
      if (segLen >= 12 && (segLen % 2) === 0) {
        const half = segLen >> 1;
        const sim = segmentPairSimilarity(
          [s, s + half], [s + half, e], feats, chroma12, isSilent, S, S_norm, N
        );
        if (sim.raw >= 0.78 && sim.norm >= 0.50) {
          refinedSegs.push([s, s + half]);
          refinedSegs.push([s + half, e]);
          continue;
        }
      }
      refinedSegs.push([s, e]);
    }

    // 6) 구간 간 쌍별 유사도 및 Average Linkage 계층적 군집화
    const M = refinedSegs.length;
    if (M === 1) {
      return [['A', refinedSegs[0][0], refinedSegs[0][1]]];
    }

    const distMat = new Float64Array(M * M);
    for (let i = 0; i < M; i++) {
      distMat[i * M + i] = 0.0;
      for (let j = i + 1; j < M; j++) {
        const sim = segmentPairSimilarity(
          refinedSegs[i], refinedSegs[j], feats, chroma12, isSilent, S, S_norm, N
        );
        const combined = sim.raw >= 0.85 ? sim.raw : (0.58 * sim.raw + 0.42 * sim.norm);
        const dist = Math.max(0.0, Math.min(1.0, 1.0 - combined));
        distMat[i * M + j] = dist;
        distMat[j * M + i] = dist;
      }
    }

    const clusterIds = averageLinkageClusters(distMat, M, 0.34);

    // 처음 등장 순서대로 A, B, C... 부여
    const cidToLabel = Object.create(null);
    let nextIdx = 0;
    const result = [];
    for (let i = 0; i < M; i++) {
      const cid = clusterIds[i];
      if (!cidToLabel[cid]) {
        cidToLabel[cid] = indexToPartLabel(nextIdx);
        nextIdx++;
      }
      result.push([cidToLabel[cid], refinedSegs[i][0], refinedSegs[i][1]]);
    }
    return result;
  }

  function renderScoreText(scoreData, targetRoot) {
    const origRoot = ((Math.trunc(scoreData.orig_root) % 12) + 12) % 12;
    const origMode = scoreData.orig_mode;
    const origKeyName = scoreData.orig_key_name;

    let resolvedRoot = origRoot;
    if (targetRoot !== null && targetRoot !== undefined) {
      const trimmed = String(targetRoot).trim();
      if (trimmed !== '' && trimmed !== 'original') {
        const parsed = parseInt(trimmed, 10);
        if (!Number.isNaN(parsed)) {
          resolvedRoot = ((parsed % 12) + 12) % 12;
        }
      }
    }

    const semitoneShift = (resolvedRoot - origRoot + 12) % 12;
    const isTransposed = semitoneShift !== 0;
    const keyInfo = getKeyInfo(resolvedRoot, origMode);
    const displayKeyName = keyInfo.keyName;
    const useFlats = keyInfo.useFlats;
    const displayKeyKorean = getKoreanKeyName(resolvedRoot, origMode);

    const lines = [
      '작성일: ' + scoreData.date_str,
      '파일명: ' + scoreData.display_name,
      '조성: ' + displayKeyName,
    ];
    if (isTransposed) {
      lines.push('원본 조성: ' + origKeyName);
    }
    lines.push('박자: ' + scoreData.ts_label);
    lines.push('진행형식: ' + scoreData.progression_form);
    lines.push('');

    const barSegmentsList = scoreData.bar_segments_list;
    const validSections = scoreData.valid_sections;

    for (let s = 0; s < validSections.length; s++) {
      const label = validSections[s][0];
      const startBar = validSections[s][1];
      const endBar = validSections[s][2];
      const secTitle = label + ' 파트';
      const startM = startBar + 1;
      const endM = endBar;

      if (startM === endM) {
        lines.push(secTitle + ' ' + startM + '마디');
      } else {
        lines.push(secTitle + ' ' + startM + '마디~' + endM + '마디');
      }

      for (let barIdx = startBar; barIdx < endBar; barIdx++) {
        const barNum = barIdx + 1;
        const rawSegs = barSegmentsList[barIdx];
        let segsToPrint;
        if (isTransposed) {
          segsToPrint = rawSegs.map(function (seg) {
            const cid = seg[2];
            return [seg[0], seg[1], cid ? [(cid[0] + semitoneShift) % 12, cid[1]] : null];
          });
        } else {
          segsToPrint = rawSegs;
        }
        const barLines = formatBarLines(barNum, segsToPrint, useFlats);
        for (let li = 0; li < barLines.length; li++) {
          lines.push(barLines[li]);
        }
        lines.push('');
      }
    }

    const resultText = lines.join('\n').trim() + '\n';
    return {
      text: resultText,
      key: displayKeyName,
      key_korean: displayKeyKorean,
      original_key: origKeyName,
      is_transposed: isTransposed,
      target_root: resolvedRoot,
    };
  }

  function extractDisplayName(fileName) {
    const raw = String(fileName || '').normalize('NFC').trim();
    if (!raw) return '분석결과';
    const base = raw.split(/[\\/]/).pop() || raw;
    const dotIdx = base.lastIndexOf('.');
    if (dotIdx > 0) {
      const ext = base.slice(dotIdx).toLowerCase();
      if (KNOWN_MEDIA_EXTS.has(ext)) {
        return base.slice(0, dotIdx).trim() || '분석결과';
      }
    }
    return base || '분석결과';
  }

  function analyzePcm(samples, sampleRate, options) {
    const opts = options || {};
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const dsp = global.ChordCaptureDSP;
    if (!dsp) {
      throw new Error('DSP 신호처리 모듈을 불러올 수 없습니다.');
    }

    const sr = sampleRate || dsp.DEFAULT_SR;
    const hopLength = dsp.DEFAULT_HOP_LENGTH;
    if (!samples || samples.length < sr) {
      throw new Error('파일 길이가 너무 짧아 코드 진행을 분석할 수 없습니다.');
    }

    const displayName = extractDisplayName(opts.fileName);
    const timeSignature = opts.timeSignature || 'auto';

    // 1) DSP 특징 추출
    const feat = dsp.extractAudioFeatures(samples, sr, hopLength, onProgress);

    if (onProgress) {
      onProgress('박자와 강박 마디 기준선을 정렬하고 있습니다...');
    }

    let tempoVal = feat.tempo > 0 ? feat.tempo : 120.0;
    let beatFrames = feat.beatFrames || [];

    // 2) 느린 발라드/어쿠스틱 더블타임 보정
    const dtRes = resolveDoubleTimeBeats(dsp, feat, tempoVal, beatFrames);
    tempoVal = dtRes.tempo;
    beatFrames = dtRes.beatFrames;

    const nFrames = feat.nFrames;
    if (beatFrames.length < 8) {
      const beatIntervalSec = 60.0 / tempoVal;
      const totalSec = samples.length / sr;
      beatFrames = [];
      for (let tSec = 0.0; tSec < totalSec; tSec += beatIntervalSec) {
        const f = Math.round((tSec * sr) / hopLength);
        if (f < nFrames) beatFrames.push(f);
      }
    }

    beatFrames = extrapolateBeatGrid(beatFrames, nFrames);

    // 3) 비트별 특징 계산
    let bf = computeBeatFeatures(
      beatFrames, feat.onsetEnv, feat.lowOnsetEnv, feat.chroma, feat.rms, nFrames
    );

    // 4) 박자 결정
    const selectedTs = TIME_SIGNATURE_LABELS[timeSignature]
      ? timeSignature
      : detectTimeSignature(bf.accents, bf.harmChanges, tempoVal);

    if (selectedTs === '6/8') {
      beatFrames = expandBeatsForSixEight(beatFrames, tempoVal);
      bf = computeBeatFeatures(
        beatFrames, feat.onsetEnv, feat.lowOnsetEnv, feat.chroma, feat.rms, nFrames
      );
    }

    const beatsPerBar = selectedTs === '3/4' ? 3 : (selectedTs === '6/8' ? 6 : 4);
    const tsLabel = TIME_SIGNATURE_LABELS[selectedTs];

    // 5) 강박 위치 및 못 갖춘 마디 내부 정렬
    const downbeat = detectDownbeatAndPickup(bf.accents, bf.harmChanges, bf.beatRms, beatsPerBar);
    const firstBarBeatIdx = downbeat.firstBarBeatIdx;

    if (onProgress) {
      onProgress('조성과 마디·박별 코드 진행을 판별하고 있습니다...');
    }

    // 6) 전체 곡 조성 추정
    const chromaMean = new Float64Array(12);
    for (let pc = 0; pc < 12; pc++) {
      let sum = 0.0;
      const rowOff = pc * nFrames;
      for (let t = 0; t < nFrames; t++) sum += feat.chroma[rowOff + t];
      chromaMean[pc] = sum / Math.max(1, nFrames);
    }
    const globalKey = detectKey(chromaMean);

    // 7) 활성 무음 기준 및 비트별 저음 크로마 집계
    const activeRmsVals = [];
    for (let i = 0; i < bf.nBeats; i++) {
      if (bf.beatRms[i] > 0) activeRmsVals.push(bf.beatRms[i]);
    }
    const beatSilenceThresh = activeRmsVals.length > 0 ? medianOfArray(activeRmsVals) * 0.08 : 0.0;

    const nTotalBeats = bf.nBeats;
    const beatBassChromas = new Array(nTotalBeats);
    const beatActiveMask = new Array(nTotalBeats);
    for (let k = 0; k < nTotalBeats; k++) {
      const f0 = beatFrames[k];
      let f1 = beatFrames[k + 1];
      if (f1 <= f0) f1 = Math.min(f0 + 1, nFrames);
      beatBassChromas[k] = sliceChromaMedian(feat.bassChroma, nFrames, f0, f1);
      beatActiveMask[k] = bf.beatRms[k] >= beatSilenceThresh;
    }

    // 8) 로컬 조성(전조 대응) + Viterbi 전역 코드 디코딩
    const localDiatonicBonuses = computeLocalKeyBonuses(
      bf.beatChromas, globalKey.root, globalKey.mode, 24
    );
    const decodedBeatChords = decodeChordsViterbi(
      bf.beatChromas,
      beatBassChromas,
      beatActiveMask,
      localDiatonicBonuses,
      firstBarBeatIdx,
      beatsPerBar
    );

    // 9) 마디별 박 단위 코드 집계
    const barSegmentsList = [];
    const barBeatChromasList = [];
    let bIdx = firstBarBeatIdx;
    while (bIdx < nTotalBeats) {
      const endBIdx = Math.min(bIdx + beatsPerBar, nTotalBeats);
      if ((endBIdx - bIdx) < Math.max(1, beatsPerBar >> 1) && barSegmentsList.length > 0) {
        break;
      }
      const barBeatChromas = [];
      const barBeatChords = [];
      for (let k = bIdx; k < endBIdx; k++) {
        barBeatChromas.push(bf.beatChromas[k]);
        barBeatChords.push(decodedBeatChords[k]);
      }
      barSegmentsList.push(groupBarBeatChords(barBeatChords));
      barBeatChromasList.push(barBeatChromas);
      bIdx += beatsPerBar;
    }

    if (barSegmentsList.length === 0) {
      throw new Error('마디별 코드 진행을 추출할 수 없습니다. 음악이 충분히 담긴 파일을 첨부해 주세요.');
    }

    if (onProgress) {
      onProgress('코드 진행 반복 패턴과 진행형식(A·B·C 파트)을 정리하고 있습니다...');
    }

    // 10) 코드 진행 기반 진행형식(A·B·C 파트) 분석
    const sections = segmentProgressionForm(barBeatChromasList, barSegmentsList);
    const validSections = sections.filter(function (sec) { return sec[2] > sec[1]; });
    const progressionForm = validSections.map(function (sec) { return sec[0]; }).join(' ');

    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dateStr = now.getFullYear() + '. ' + mm + '. ' + dd + '.';

    const scoreData = {
      date_str: dateStr,
      display_name: displayName,
      orig_root: globalKey.root,
      orig_mode: globalKey.mode,
      orig_key_name: globalKey.keyName,
      ts_label: tsLabel,
      progression_form: progressionForm,
      valid_sections: validSections,
      bar_segments_list: barSegmentsList,
    };

    const rendered = renderScoreText(scoreData, null);
    const sectionDisplayNames = validSections.map(function (sec) { return sec[0] + ' 파트'; });

    return {
      text: rendered.text,
      score_data: scoreData,
      key_options: getKeyOptionsForMode(globalKey.mode, globalKey.root),
      tempo: Math.round(tempoVal * 10) / 10,
      key: globalKey.keyName,
      key_korean: rendered.key_korean,
      original_key: globalKey.keyName,
      orig_root: globalKey.root,
      orig_mode: globalKey.mode,
      time_signature: tsLabel,
      time_signature_code: selectedTs,
      progression_form: progressionForm,
      total_bars: barSegmentsList.length,
      sections: sectionDisplayNames,
    };
  }

  global.ChordCaptureChordEngine = {
    TIME_SIGNATURE_LABELS: TIME_SIGNATURE_LABELS,
    getKeyInfo: getKeyInfo,
    getKoreanKeyName: getKoreanKeyName,
    getKeyOptionsForMode: getKeyOptionsForMode,
    chordToKorean: chordToKorean,
    detectKey: detectKey,
    segmentProgressionForm: segmentProgressionForm,
    renderScoreText: renderScoreText,
    analyzePcm: analyzePcm,
  };

  // 메인 스레드(window) 환경에서는 Web Worker 브릿지(ChordCaptureEngine) 자동 등록
  if (typeof window !== 'undefined' && global === window) {
    function runAnalysisInWorker(samples, sampleRate, fileName, timeSignature, onProgress) {
      return new Promise(function (resolve, reject) {
        if (typeof Worker !== 'function') {
          reject(new Error('WORKER_UNAVAILABLE'));
          return;
        }
        let worker;
        try {
          worker = new Worker('./js/analyzer_worker.js');
        } catch (err) {
          reject(new Error('WORKER_UNAVAILABLE'));
          return;
        }

        let settled = false;
        function cleanup() {
          if (worker) {
            try {
              worker.terminate();
            } catch (e) {
              // 무시
            }
            worker = null;
          }
        }

        worker.onmessage = function (ev) {
          const msg = ev.data || {};
          if (msg.type === 'progress') {
            if (typeof onProgress === 'function' && msg.message) {
              onProgress(msg.message);
            }
            return;
          }
          if (settled) return;
          settled = true;
          cleanup();
          if (msg.type === 'result') {
            resolve(msg.result);
          } else {
            reject(new Error(msg.message || '코드 진행 분석 중 오류가 발생했습니다.'));
          }
        };

        worker.onerror = function (err) {
          if (settled) return;
          settled = true;
          cleanup();
          // file:// 등 로컬 프로토콜에서 Worker 로드가 차단된 경우 폴백 신호 반환
          reject(new Error('WORKER_LOAD_FAILED:' + (err && err.message ? err.message : '')));
        };

        // Transferable로 복사 없이 전달하되, 실패 시 메인 스레드 폴백을 위해 사본을 만들지 않고 바로 전달
        worker.postMessage(
          {
            pcm: samples,
            sampleRate: sampleRate,
            fileName: fileName,
            timeSignature: timeSignature,
          },
          [samples.buffer]
        );
      });
    }

    async function analyzeFile(file, options) {
      const opts = options || {};
      const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
      const timeSignature = opts.timeSignature || 'auto';
      const audioMod = global.ChordCaptureAudio;
      if (!audioMod || typeof audioMod.decodeMediaFile !== 'function') {
        throw new Error('오디오 디코더 모듈을 불러올 수 없습니다.');
      }

      const decoded = await audioMod.decodeMediaFile(file, onProgress);

      // Worker가 차단된 환경(file:// 등)을 대비해 프로토콜 확인 후 실행
      const canUseWorker =
        typeof Worker === 'function' &&
        global.location &&
        global.location.protocol !== 'file:';

      if (canUseWorker) {
        try {
          return await runAnalysisInWorker(
            decoded.samples,
            decoded.sampleRate,
            file.name,
            timeSignature,
            onProgress
          );
        } catch (err) {
          const errMsg = err && err.message ? err.message : '';
          if (errMsg !== 'WORKER_UNAVAILABLE' && !errMsg.startsWith('WORKER_LOAD_FAILED:')) {
            throw err;
          }
          // Worker가 전송 전에 이미 buffer를 분리했을 수 있으므로 재디코딩 후 메인 스레드 폴백
          const fallbackDecoded = decoded.samples.byteLength > 0
            ? decoded
            : await audioMod.decodeMediaFile(file, onProgress);
          return analyzePcm(fallbackDecoded.samples, fallbackDecoded.sampleRate, {
            fileName: file.name,
            timeSignature: timeSignature,
            onProgress: onProgress,
          });
        }
      }

      // file:// 직접 열기 등 Worker 미지원 환경 폴백
      return await new Promise(function (resolve, reject) {
        window.setTimeout(function () {
          try {
            const res = analyzePcm(decoded.samples, decoded.sampleRate, {
              fileName: file.name,
              timeSignature: timeSignature,
              onProgress: onProgress,
            });
            resolve(res);
          } catch (err) {
            reject(err);
          }
        }, 20);
      });
    }

    global.ChordCaptureEngine = {
      analyzeFile: analyzeFile,
      renderScoreText: renderScoreText,
    };
  }
})(typeof self !== 'undefined' ? self : window);
